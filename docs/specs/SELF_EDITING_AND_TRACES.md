# Self-editing with hot reload, and traces that explain themselves

An investigation: where the project is today, what each goal needs, and the steps between. Facts marked *(measured)* come from
experiments run for this document; the rest from reading the code. **Built since** (section 6): the plugin kernel with live reload
(docs/PLUGINS.md, docs/RELOAD.md), and a first slice of the trace work: the session trace builder over stored data, with the provenance
of every call. The rest of the plan below is still a plan.

Two goals:

1. **Edit the agent-harness live and have it hot-reload, so it can edit itself.**
2. **Traces that make it easy to see what was good, what failed, and what needs improving.**

They interlock: a self-edit is only safe if there is evidence about the change, and that evidence is the trace.

---

## 1. The current shape

| Area | What exists | What is missing for the goals |
|---|---|---|
| Durability | Sessions, turns, a queue, claim-once, heartbeats, recovery of stale turns and lost jobs, SQLite in WAL mode | two connections to one file wait for the write lock with an async retry, `immediate` and `busyMs` on by default (docs/SQLITE.md); `env.worker` and `env.openUnit` are only set by tests |
| A running host | **None.** There is no long-running process. Only helper servers (`tools/Serve.ts`, the model gateway) | A composition root: environment, agent source, worker loop, an API, a supervisor |
| Agents | Built **per turn** by an `IAgentSource` from an `AgentSpec` (declarative, has a `revision`) | No store for specs; sources are registered in code |
| Tools | Code (`tool()`), MCP servers (separate processes), built-ins incl. `read_file`/`write_file` | No edit/run tool set for a coding agent on the harness's own repo (a coding CLI harness has its own) |
| Config | `config/model_labs.yaml` and `config/model_providers.yaml`, read once when the shared client is first built (the catalogue plugin does follow them) | No file watching, no atomic swap |
| Graphs, nodes | Code, registered by kind (`chat`, `evaluation`, `operation`) | Not data-driven |
| Traces | Events (48 kinds) are journaled by `TraceWriter`; writes one JSONL per turn to an `ITraceStore`, never breaks a turn; spans for model and tool calls; turn cause, spend and usage on the row; feedback ratings | **No analysis**: nothing derives "what went well/badly" from a trace. No viewer. No OTel exporter configured. Live test runs keep only pass/fail |
| Evaluation | Python `evals-core` (judge, deterministic checks, report with trend, run archive) is not ported | The judge/check/report/gate pattern is the model to follow |

The strongest fact for goal 1: **an agent is built fresh for every turn.** A change to what an agent is (its spec, tools,
instructions) can take effect at the next turn with no restart. The strongest fact for goal 2: **the raw trace is already
complete and durable.** What is missing is everything after it.

A real example of the gap in goal 2, from this project: in the latest live run, four scenarios failed. Two of them
(Claude Code on Bedrock, background jobs) have now failed twice in a row. Today the only way to learn why is to reproduce the
scenario by hand. That is the cost traces should remove.

---

## 2. Goal 1: hot reload, and an agent that edits itself

### 2.1 What "reload" can mean: four tiers by blast radius

A change should be applied at the lowest tier that can hold it.

| Tier | What changes | How it is applied | Restart? |
|---|---|---|---|
| **T0 data** | the model files (`model_labs.yaml`, `model_providers.yaml`), agent specs, skills, prompts, mocks, harness options | Re-read at a **turn boundary**: a watcher validates the file, builds an immutable snapshot, swaps it atomically. A turn in flight keeps the snapshot it started with | No |
| **T1 extension code** | A tool, a graph node, a harness binding, an operation's prompt | Loaded as a **plugin** with its own version and health check (see 2.2) | No |
| **T2 core code** | The loop, session services, db layer | **Blue/green process swap**: start the new release on the same database, health-check it, let the old one drain | New process, no lost turns |
| **T3 schema** | Tables and columns | Additive-only migrations, applied before the swap; a destructive change is a human decision | With T2 |

### 2.2 What Bun can do, measured

Both experiments reloaded a module that imports another module, then changed both files.

| Mechanism | Reloads the changed module | Reloads its dependencies | Keeps process and globals | Class identity after reload |
|---|---|---|---|---|
| `import("./m.ts?v=2")` cache-busting *(measured)* | Yes | **No**: the dependency stayed at its old version | Yes | The entry's classes are new, its dependencies' are old |
| `bun --hot` *(measured)* | Yes | Yes | Yes (`globalThis` and process age survive) | **New identity every reload**: `Marker same class as before: false` |

What this means:

- **A cache-busted import is safe only for a self-contained plugin.** Its dependencies stay stale, which is wrong when they are the thing being edited.
- **`bun --hot` reloads everything but breaks `instanceof` across the boundary.** An `AiRole`, an error class, or an agent object created before a reload no longer matches the code after it. Anything that lives across a reload must be plain data or be re-created. A running turn holds old-class objects while a new turn holds new ones.
- **Process boundaries have no such problem.** That is why T2 swaps processes, and why T1 is best served by a separate process where it can be (an MCP server is already exactly that: our tool boundary, restarted independently).
- A third option, bundling a plugin with `Bun.build` into one file with the shared libraries marked external, keeps identities shared and gives a fresh dependency graph. It is the likely choice for in-process plugins, and needs a prototype.

### 2.3 Why blue/green is cheap here

Turns are already durable and claimed exactly once, with heartbeats and stale-turn recovery. So swapping the host is: the new process
starts claiming; the old one stops claiming and finishes what it holds; after a drain timeout the new one takes over any
stragglers with the existing stale-turn recovery (`recoverStaleTurns`, which closes them; a turn is not carried on). There is no new durability mechanism to invent. What is missing is the process
that does the swapping (a supervisor), and the health check (two processes on one SQLite file already wait for the write lock: docs/SQLITE.md).

In-process state that does not survive a swap must either be rebuilt from the store or be tolerated: the job registry
(jobs are in-process by design, a swap marks the old process's jobs `lost`), the approver waiters, the CLI child
processes (they die with their host).

### 2.4 How the agent edits itself safely

1. **A `self-edit` session type** whose agent works in a **git worktree** of the harness repository, never the live tree
   (the repository's worktree rule). The editor is a coding harness (Claude Code or Pi) or our own loop with `write_file`
   plus a run tool.
2. **A gate** runs in that worktree: typecheck, unit tests, the deterministic Gherkin features, and a chosen live smoke
   set. It produces a **change report**: the diff, the results, and a comparison of candidate against baseline traces
   (goal 2 supplies this).
3. **Promotion** is by risk class. T0 changes can auto-promote on a green gate. T1 needs approval. T2 and anything on the
   protected list needs a person.
4. **Rollback**: the previous release stays on disk, there is a last-good pointer, and a smoke scenario runs after every
   swap. A failing smoke reverts automatically.
5. **Guardrails**, because an agent that edits the code that judges it can weaken the judge:
   - a **protected paths** list (approvals and permissions, the identity file, the gate, the trace writer and analysis, the supervisor) that a self-edit cannot change without a person;
   - the editor cannot approve its own promotion;
   - a budget per self-edit session (steps, cost, files touched);
   - every self-edit is a session with a trace: the audit trail is the trace;
   - a kill switch that stops promotion and pins the current release.

### 2.5 Gaps from today to there

1. A host process (composition root, worker loop, API).
2. A supervisor, release directories, drain, health check, rollback.
3. A watcher and an atomic snapshot for T0, with validation that keeps the previous snapshot on error.
4. A plugin loader for T1 (decision needed: bundled in-process vs separate process).
5. A store for agent specs and skills: files in the repository (versioned by git, so the `revision` is the commit) is the natural fit for self-editing.
6. The self-edit session type, worktree provisioning, the gate runner, the protected-paths check.
7. `env.worker` / `env.openUnit` wired in the host.

### 2.6 Steps (each with an acceptance test)

| Step | Delivers | Acceptance |
|---|---|---|
| **M0 Host** | `bun run host`: environment, agent source, worker loop (drain the queue, run claimed turns, heartbeats, recover stale turns, jobs and approvals), and an API on `Bun.serve` (create session, send, stream the feed, answer approvals, list jobs and child sessions). `env.worker`, `env.openUnit` | Run a session through HTTP; kill the host mid-turn; a second host takes the turn over |
| **M1 T0 reload** | Watcher + atomic snapshot for models, specs, skills, prompts | Edit the instructions: the next turn uses them, the turn in flight did not change; a broken file is rejected and the old one stays |
| **M2 Release and drain** | Supervisor, release directories, blue/green, health check, rollback | Change core code and swap with no lost turn; a turn that spans the swap completes; a bad release reverts by itself |
| **M3 Self-edit and gate** | Self-edit session type, worktree, gate runner, change report, protected paths, promotion policy | Ask the agent to add a tool: it edits in a worktree, the gate passes, a person approves, it is promoted; touching a protected path is refused |
| **M4 T1 plugins** | The plugin loader with versions and health | Edit a tool: its next call uses the new code, the host never restarted |
| **M5 Safety** | Budgets, audit, kill switch, automatic revert on a failed post-swap smoke | A deliberately broken self-edit is caught by the gate; a broken release is rolled back |
| **M6 Improvement loop** (optional) | Trace analysis proposes a change, the agent makes it, the gate compares to baseline | A regression flagged in traces leads to a candidate that clears it |

---

## 3. Goal 2: traces that explain what was good, what failed, what to improve

### 3.1 What the reader needs

Three questions, answered without reading raw events:

1. **What was good?** Which behaviours worked, so they are protected (the approval was asked first, the tool error was reported honestly, the budget held).
2. **What failed, where and why?** The step, the cause, the evidence, and what the model and the tools did around it.
3. **What should improve, and what would change it?** A pattern across runs, pointing at a lever: a tool description, a prompt, a schema, a budget, a model choice, or code.

### 3.2 Layers

| Layer | Content | Status |
|---|---|---|
| **L1 Capture** | Every event, durably, never breaking a turn | Exists. Gaps: a **run manifest** (model, settings snapshot, release id and git sha, config revision, harness CLI version), bounded tool inputs and outputs, approver decisions with who and how long it waited, the delegation and job tree, the CLI process facts (exit code, stderr tail) |
| **L2 Turn report** | A deterministic summary **derived from the trace** by a pure function, with a versioned schema | New |
| **L3 Judging** | Optional model-as-judge against a rubric, after cheap deterministic checks, each verdict citing event ids and recording judge model and prompt hash | New, following `evals-core` |
| **L4 Comparison** | Runs, models and harnesses side by side, regressions against a baseline, findings aggregated by frequency | New |
| **L5 Viewer** | A readable timeline for one turn or run | New |

### 3.3 The turn report

Derived from the trace, one per turn, nesting the reports of child sessions:

- **Outcome**: status, cause, and the step where it ended.
- **Timeline** of phases with latency: context building, each model call (tokens, cost, latency), each tool call (name, ok / failed / denied / timed out, latency, repairs), each approval (asked, waited, answer), waits, delegated children, jobs.
- **Budget**: used against limit for steps, tokens, cost, seconds.
- **Signals** (counters and flags): repair loops, the same tool called with the same input repeatedly, an empty or very short answer, a tool error that the answer ignores, a turn ended by its budget, a long approval wait, retry bursts, context growth between calls, cache hit rate.
- **Findings**: each is `{ id, severity: good | info | warn | fail, evidence: [event ids], explanation, lever }`, where the lever says what to try (prompt, tool description, schema, budget, model, code). Rule based first (10 to 15 rules), so they are cheap, repeatable and testable against fixtures.

### 3.4 What this project needs first: the live test archive

Every live Gherkin scenario already collects its events. Today they are thrown away. Writing them per scenario, with a report and
the failing step, would have answered the four open failures without a reproduction:

```
traces/<run>/<scenario>/trace.jsonl     the events
traces/<run>/<scenario>/report.json     the derived report
traces/<run>/<scenario>/report.md       the readable timeline, findings first
traces/<run>/summary.md                 matrix table, top findings, regressions against the previous run
```

A failing scenario's report leads with the failing step and the last events before it.

### 3.5 Steps

| Step | Delivers | Acceptance |
|---|---|---|
| **T0 Run archive** | Per-scenario trace and a basic markdown timeline from the live suite | After a live run, every failure has a file that shows what the model did |
| **T1 Turn report** | The derivation function, schema v1, fixtures | Golden-file tests over recorded traces |
| **T2 Findings v1** | About 12 rules with evidence | Each rule has a passing and a failing fixture |
| **T3 Matrix and trend** | `summary.md`: pass rate, latency, cost, tool-error rate per model and harness; regression against the last run | The matrix makes a per-model quirk visible (for instance, "Pi + DeepSeek never asked before a write") |
| **T4 Viewer** | Static HTML (timeline, collapsible tool calls, delegation tree, approvals, findings) and `bun run trace show <turn>` | A person finds the cause of a failure in under a minute |
| **T5 Judge and gate** | Rubric verdicts with deterministic checks first; a gate usable by the self-edit pipeline | The gate rejects a candidate that regresses a baseline trace |
| **T6 Manifest and export** | The run manifest in every trace; optional OTel export | A trace says which release and config it ran on |

---

## 4. How the two fit, and a recommended order

The self-edit gate (M3) needs the change report, and the change report needs T1 to T3. So the trace work is a prerequisite, not
a parallel nicety.

Recommended order, in two tracks that can run side by side:

- **Track B (traces)**: T0, then T1, T2, T3, T4. T0 pays off immediately: it explains the failures that are open right now.
- **Track A (host and reload)**: M0, M1, M2.
- **Join**: M3 only when T1 to T3 exist (the gate needs evidence), then M4, M5.

## 5. Decisions for the project owner

1. **Where do agent specs, skills and prompts live?** Files in the repository, versioned by git, is the proposal.
2. **First reload tier.** T0 (config) first and T2 (process swap) second is the proposal. Is in-process T1 (plugins) required, or is "tools are MCP servers" enough?
3. **Supervisor.** A small purpose-built one, or an existing process manager?
4. **Database.** SQLite in WAL with a busy timeout is enough for two hosts during a swap; a real multi-writer setup would be Postgres. Which?
5. **Who approves a promotion**, and what is on the protected-paths list?
6. **Which editor** does the self-edit: a coding CLI (richer, but its own loop) or our own loop with edit tools (fully traced by us)?
7. **Traces carry tool inputs and outputs.** What is screened or kept for how long, and local directory or object store?

---

## 6. Implemented: the explainable session (a first T0 and T1 slice)

A session is explained from stored data alone, with the plugin that served each call. Nothing is guessed afterwards.

**Capture.**

- The kernel's `provenance` service (`packages/kernel/src/Provenance.ts`) resolves a registry entry to the plugin row that registered it,
  its bundle hash and swap count (rows mounted from a file), its `version` and the module, **at the moment of the call**, and announces
  `provenance/recorded` (each record also has the kernel `boot` id).
- `registryAgent` (`packages/plugin-agent/src/Host.ts`) notes the harness (`request.received`), the model and provider (`model.requested`) and the
  tool or skill (`tool.started`). `packages/plugin-trace/src/Archive.ts` writes the records to `<dir>/provenance/<turnId>.jsonl`, synchronously.
- The turn's events are the session trace store's (`TraceWriter`, unchanged); the rows are the session tables (sessions, turns, tool
  calls, approval asks, jobs).

**The trace.** `buildSessionTrace(source, sessionId)` (`packages/plugin-trace/src/Builder.ts`) returns `{ nodes, sessions, problems }`. A node has
`id`, `kind`, `parentId`, `sessionId`, `turnId`, `at`, `endedAt`, `durationMs`, `title`, `data` and `provenance`. Kinds and parents:

| Kind | Hangs from | Carries |
|---|---|---|
| `session` | the call that started it (a sub-agent), else nothing: the one root | agent, type, owner, parent session, turn and call |
| `turn` | its session, or the job whose end started it | state, model and tool call counts, tokens, harness provenance |
| `model_request` | the turn | step, purpose, address, messages sent, tools offered, model and provider provenance |
| `model_response` | its request | stop reason, tokens, the tools it asked for, the assistant message id |
| `tool_call` | the response whose message asked for it | tool, input, call and tool-use ids, plugin, bundle, version |
| `approval`, `escalated_approval` | its call; the approval of the child that raised it | decision, who, how long; the origin session, the path, who answered |
| `tool_result` | its call | state, output, error, how long it ran |
| `job` | the call that started it | state, output, delivery, delivered turn |

Ids that repeat across turns (a call id is only unique in its turn) are prefixed by the turn. `traceProblems` reports a step whose parent
is missing, a tool call with no result, more than one root, and a turn whose own counts of model and tool calls exceed what the trace holds
(lost events). `renderSessionTrace` prints the tree. A short real one (the scenario that reloads a tool mid-turn):

```
session chat "worker"
  turn final_answer: 6 model calls, 5 tool calls, 75 in / 27 out tokens (750 ms)  [harness: plugin "own" bundle e01f1dbb]
    model request #3 to fake:scripted  [model fake:scripted: plugin "provider-fake" bundle ba40095c; provider fake: plugin "provider-fake" bundle ba40095c]
      model response: asks for write_file [12 in / 4 out] (5 ms)
        tool call write_file {"path":"notes/out.txt","content":"traced"}  [tool write_file: plugin "builtin" bundle c4a7847b]
          approval for write_file: approved by ann (13 ms)
          tool result succeeded: wrote 6 characters to notes/out.txt (15 ms)
    model request #4 to fake:scripted  [...]
      model response: asks for greet [13 in / 5 out] (9 ms)
        tool call greet {"name":"Ada"}  [tool greet: plugin "greet" bundle 4751168b version v1]
          tool result succeeded: hello Ada (v1) (8 ms)
    model request #5 to fake:scripted  [...]
      model response: asks for greet [14 in / 6 out] (5 ms)
        tool call greet {"name":"Ada"}  [tool greet: plugin "greet" bundle 364eb3ea version v2]
          tool result succeeded: hello Ada (v2) (8 ms)
```

**Tested** in `tests/bdd/plugins/FullLoop/SessionTrace.feature`: links and timing of a six-iteration turn, provenance that changes after a
live reload in the same session, a tool that no plugin serves after its plugin was unmounted, a sub-agent's child session and its
approval answered at the origin session, a background job with the turn that delivered it, a session continued after the kernel was
rebooted over the same database, and a trace of lost events reported as problems.

**Not built, still the plan.** The rule-based findings and judging (T2, T5), the matrix and trend (T3), the viewer (T4), a run manifest
(release id, git sha, settings snapshot) and an OTel export (T6); the live suite's per-scenario archive (T0 for live runs); bounding
and screening tool inputs and outputs in the trace. The trace is built on demand from stored data, it is not itself stored. Provenance
names a plugin row and bundle hash, not a git revision of its source. Two limits stay: core code under `packages/` is shared and not reloaded
by a plugin swap, and the reload measurements are from Windows only.
