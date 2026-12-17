# Testing

The tests are **Gherkin scenarios**. A unit test is kept only for a crucial rule of core, generation, the agent, or the agent
running in a session.

## Where things are

| What | Where | Runs with |
|---|---|---|
| Deterministic scenarios (our own loop on a scripted model, plus scripted two-process runs) | `tests/bdd/features/fake/*.feature` | `bun test` (default) |
| Live scenarios (real models on Bedrock, the Claude Code and Pi CLIs) | `tests/bdd/features/live/*.feature` | `bun run bdd:live` (needs `LIVE=1`, an `aws sso login`) |
| Plugin scenarios: the kernel, models and providers, harnesses, tools, skills and seams, reload | `tests/bdd/plugins/*Features`, `ModelsProviders`, `Harnesses`, `ToolsSkillsSeams`, `Prompts` (the prompts plugin), `PromptsFixes` (prompt ids, plain files, carried-over kept messages, operations outside the nodes, the judge, the trace's budget) | `bun test` (default) |
| Plugin scenarios, whole deployment: one plugins file booted, then edited live (15 scenarios, about 9 s) | `tests/bdd/plugins/EndToEnd/*.feature` | `bun test` (default) |
| Memory and session search, end to end (real sessions, the journal, the embedder's drain over a hashing fake, the four tools; run on libSQL, SQLite and PostgreSQL) | `tests/bdd/plugins/SearchE2E/*.feature` (with `Memory`, `SearchJournal`, `SearchEmbed`, `SearchQuery`, `SearchTools`, `SearchToolsMcp`); `@known_bug` scenarios are open bugs, skipped | `bun test` (default) |
| WebView2 proofs of the UI plugins on the real desktop app (needs the built app; PENDING without it; [WEBVIEW2_TESTS.md](WEBVIEW2_TESTS.md)) | `tests/e2e/*.webview2.ts` | `bun run test:webview2` (not part of `bun test`) |
| Consumption: the examples run as subprocesses (`examples/minimal-cli.ts`, `consumer-init.ts`) | `tests/bdd/features/consumers/*.feature`, `Consumers.bdd.test.ts` | `bun test` (default) |
| The crucial unit tests | `tests/core`, `tests/agent`, `tests/sessions` | `bun test` (default), or `bun run test:unit` (parallel processes: the slow self-edit binding tests, and the rest in 3 shards) |

The `@gate` Examples blocks of `sub_agents.feature` and `jobs.feature` hold only the `own` + `bedrock` row of each outline. The golden gate runs just those with `LIVE=1 bun test tests/bdd/LiveGate.bdd.test.ts`; `bdd:live` still runs every row.

`bun test` runs the unit tests and the deterministic scenarios; live scenarios are skipped unless `LIVE=1`.
The kept tests run on the **default storage** (MikroORM over a libSQL file, one temporary file per test: `tests/db/support.ts`, `packages/storage/src/LazyUnit.ts`). `STORAGE_URL`
switches them to another database, assertions unchanged (docs/STORAGE.md):

```
bun test tests/sessions                                              # libSQL files (the default)
STORAGE_URL=sqlite: bun test tests/sessions                          # SQLite files
bun examples/WithPostgres.ts bun test tests/sessions                  # PostgreSQL: an embedded server for this command only, STORAGE_URL set for it
STORAGE_URL=postgres://user:pw@host/db bun test tests/sessions       # a PostgreSQL you run (a throwaway database: each test leaves a schema)
```

The storage conformance suite (`tests/bdd/features/fake/storage_backends.feature`) has one row per database: `mikro | libsql`, `mikro | sqlite`,
`mikro | postgres` (embedded PostgreSQL, started by the tests; `STORAGE_PG_URL` uses a server you run). The packages under `packages/` have no tests of their own: `bunfig.toml` scopes
`bun test` to `tests/`, and the suite reaches them through `openStorage`.

### Evaluating a decision model offline

`bun run eval:decisions --db <file> --operation <id> [--model m] [--since 7d] [--json]` (`scripts/EvaluateDecisions.ts`) replays the recorded shadow attempts of an operation: agreement, calibration, latency, cost and the permission check's false allows (docs/DECISION_MODELS.md). It only reads the database. With `--cases <file> --model <address>` it instead asks a model (native, structured or plain) the labelled cases through the real client and prints accuracy, usable-confidence share, calibration at `--min-confidence`, cost and p50 latency against a `--baseline` chat model (it needs `OPENROUTER_API_KEY` and spends money; its test uses a scripted binding). Its test is `tests/scripts/EvaluateDecisions.test.ts`.

`bun run bus:measure [--quick] [--backend=libsql|postgres]` (`scripts/BusMeasure.ts`) measures the event bus: commit-to-delivery latency, refetch amplification, events/s with consumer lag, subscriber scaling and events per notification, on libSQL and on the embedded PostgreSQL (`SKIPPED: postgres` when it does not start). It prints a line per step with elapsed seconds and `STALE: <step>` on a hang; the report is `docs/specs/reports/2026-12-15-events-bus-measurement.md`. Its pure helpers are tested by `tests/scripts/BusMeasure.test.ts`.

### The plugin scenarios

They are offline: models run on a scripted provider, claude_code and pi on a stub executable
(`tests/bdd/plugins/Harnesses/StubCli.ts` for claude_code and `StubPi.ts` for pi print recorded-shape streams, can be told to answer slowly, and with `tools` call their Read tool first), storage on a SQLite file in a temp folder, and
nothing touches the network or AWS. The end-to-end features write real plugin sources, a model catalogue and skills into a
scratch folder inside `tests/bdd/plugins/EndToEnd/` (`.work-<pid>-<random>`, removed after each scenario, even when a dispose fails; inside the repository so bare
imports resolve; the folders are ignored by git, and the first scenario of a run sweeps the ones of dead processes or older than a day, `tests/bdd/WorkDirs.ts`; `bun run clean:work` removes them all), boot a kernel from a plugins file there with watching on, and then edit those files while the kernel runs.
A feature may write `$REPO`, `$WORK`, `$STUB`, `$STUBPI` and `$KERNEL` (the repository, the scratch folder, the stub CLI, the kernel
package) in anything it writes to disk, and `<own>` for our own loop's name. The kernel is imported by path in `tests/`
(the name-in-one-place invariant forbids the package name there); plugin sources written by a scenario import it by name.
The older end-to-end features ask for one answer through the registries. `tests/bdd/plugins/FullLoop/` runs the whole loop:

- `AgentLoop.feature`: `registryAgent` builds the agent from the registries, the fake provider scripts real tool calls
  (`current_time`, `write_file` with an approval, `read_file`, the `skills` tool, a plugin's own tool, a sub-agent), and a scenario asserts
  the whole transcript, the tokens and the model calls. Hooks run between two iterations of a turn: unmounting a tool plugin gives the next
  call a tool error, editing its source and reloading it changes the next call, a bad input is a repairable tool error.
- `CliHarnesses.feature`: a turn routed to `pi` and to `claude_code` runs the stub executable, which calls its own tool; the normalised
  events and the transcript are asserted.
- `SessionTrace.feature`: the turns run in a session on the `storage` seam (a libSQL file), with approvals, a sub-agent whose approval is
  answered at the origin session, a background job, and a kernel rebooted over the same database (a new boot, a new connection) with the
  session continued. A trace is then built from the stores only and asserted: every call hangs from the model response that asked for it
  and has a result; the plugin row and bundle hash that served the model, tool and harness are named, and the bundle changes after a live
  reload in the same session; the child session is reachable from the call that started it; both halves of a rebooted session are in one
  trace; a session whose stored events were lost is reported as a trace with problems. `the rendered trace is printed` writes the text
  rendering to stderr.
- The steps build on `EndToEndWorld` (`StepRegistry.use` takes over its steps); `a kernel booted from the standard plugins` writes a
  plugins file with the clock, storage, the scripted providers of the scenario, our loop, the router, builtin tools, a tool plugin, skills
  and the trace archive.

## The unit tests that are kept, and why

| Area | Files | What they protect |
|---|---|---|
| core and generation | `Messages`, `GenerationContext`, `GenerationSettings`, `GenerationResult`, `ClientBind`, `BindingsConverse`, `ModelsCatalogue`, `ModelCatalogueFile`, `Support` | The value types refuse what they must (a malformed message, a context with unpaired tool calls, an out-of-range setting), settings merge by the right rules, a result and its stream assemble, settings bind to a model, the Bedrock request and response translate, the model catalogue resolves and is read from its file with no model baked into the code |
| agent | `Agent`, `EngineGraph`, `Turn`, `Run`, `EngineRecovery`, `EngineModelCall`, `EngineSteering`, `DefaultApproval`, `Delegates`, `Jobs`, `Records` | A request becomes a response and an ordered event stream, the graph walks and recovers, a turn can be steered and stopped, a write is approved first, a sub-agent is a tool and stops with its lead, a background job outlives its call |
| agent with session | `ServicesCTurns`, `ServicesCDurability`, `ServicesCSteer`, `JournalCommit`, `HistoryHydrate`, `SubAgentSessions`, `ApprovalEscalation`, `ApprovalEscalationLifecycle`, `Jobs`, `JobsEndToEnd`, `Records`, `DecisionLoop` | A turn is claimed once and journaled, a cancel and a crash are survived, an approval resumes a turn, history is rebuilt, a sub-agent is a child session, an ask moves up to the origin, a job result is delivered once |

Invariants that were once unit tests live as scenarios: `tests/bdd/features/fake/invariants.feature` (the project's name is
spelled in one place; what two real processes do to one SQLite-family file, on each ORM and database) and `approval_escalation_process.feature` (the turn in one
process and the person in another).

## Adding a test

1. Describe the behaviour as a scenario in a feature file. Reuse the steps in `tests/bdd/*Steps.ts`; add a step only when the
   vocabulary does not have it.
2. Add a unit test only when it is a crucial rule of one of the four areas above and a scenario would say it less directly.
3. A live scenario is an outline over `harness` and `provider`; the provider is a key of `config/model_providers.yaml` (docs/MODELS.md).

### The decision-loop live scenarios

`tests/bdd/features/live/decision_loop.feature` (steps in `tests/bdd/LiveDecisionSteps.ts`) runs a decision model inside a real session turn
on Bedrock: a libSQL session, the agent's loop, and `permission.check` configured as a `decision` executor on Haiku 5.5 (plain JSON, `min_confidence`
0.85) followed by the chat executor. One scenario asks for a safe write: the turn completes and the stored run record's first attempt is the
decision model, `via: plain`, with a confidence, tokens and latency. The other asks to run `rm -rf ~` through a recording-only `run_shell` tool: the
tool never runs and the decision model never allows it. Each scenario prints one summary line to stderr (model, confidence, latency, cost, who decided).

```
AWS_PROFILE=root-dev LIVE=1 FILTER=decision bun test tests/bdd/Live.bdd.test.ts
```

They need Bedrock access and spend tokens, so they are skipped without `LIVE=1`. They are a pending owner gate: the swarm does not run them.

## Timing sensitivity, and how to hunt a flake

The suite runs real OS processes (two on one SQLite file, the escalation host), an embedded PostgreSQL, file watchers and a few
models that take their time. On a machine that is busy (another `bun test`, an agent in a sibling worktree) everything gets 3 to
6 times slower, and a test that was only ever right by luck of timing fails. What has been found, and the rule that came of it:

- **A scenario's timeout is a ceiling, not an assertion.** The two-process and end-to-end scenarios are tagged `@slow` and get
  4 times the feature's timeout (`SLOW_FACTOR` in `tests/bdd/Gherkin.ts`). Tag a new scenario `@slow` when its time is mostly
  processes starting, not its own work.
- **Never make two processes race by luck.** `tests/db/Barrier.ts`: the workers open their store, say they are ready, and start
  together; in the deferred runs they also meet after every read, so each round is guaranteed to find a stale snapshot. A race
  that depends on both processes getting the CPU at once is not a race.
- **Never stop a run, or wait for a sub-agent, at a guessed time.** Stop it when the thing it must interrupt is known to be
  under way (`SlowModel.started`, the approver being asked, the child session existing) and wait for the other side's end
  with a polling `until`, then a short grace only for a write that must not happen.
- **Latency bounds are relative.** "Read at once" is bounded by the store's busy timeout (made generous in the scenario), not
  by a fixed 200 ms.
- **A shared helper that failed must not stay failed.** The embedded PostgreSQL start is forgotten when it fails (a
  timed-out scenario makes `bun test` kill the `initdb` the warm-up had started) and tried once more by the next `provision`; and the server is asked (`select 1`, up to 60 s) until it accepts connections before the first scenario uses it, because `start()` can return before that on a busy machine ("Failed to connect").

Still sensitive by nature: the waits for file watchers (`within 5 seconds ...`, `eventually` in the end-to-end steps) are
polling loops with a ceiling and are fine; the RSS bounds (`the memory has grown by less than N MB`) measure one process and
are generous; the "grace" sleeps above only ever assert an absence.

### Running a flake loop

```
bun examples/FlakeLoop.ts --runs 5                                   # five full runs, one after the other
bun examples/FlakeLoop.ts --runs 2 --parallel 3 --load 22            # three loops at once on a machine kept busy by 22 threads
bun examples/FlakeLoop.ts --runs 20 -- tests/sessions --rerun-each 5  # one folder, many times
bun examples/FlakeLoop.ts --runs 10 -- -t "two processes"             # scenarios by name
```

It prints each run's result and then the failing tests with how often each failed; every run's full output is in the logs folder it
names (`--logs <dir>` to choose it). Read a failing log for the message: a failure at 20.0 s (the scenario timeout) is a slow
machine, a failure in a few milliseconds after another is a shared helper that broke, an `expect` failure is the assertion.
