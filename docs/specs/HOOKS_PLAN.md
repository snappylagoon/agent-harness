# Hooks: reacting to what the harness does

Status: the foundation is built (H0 catalogue and H1 dispatcher in part): the catalogue of 33 events with a payload schema each (one file per event), the decision schema, the dispatcher (observe queues, gate combination, failure policy, caps, recording as `hook.*` events), `agent.onHook`, `agent.gate`, `agent.useHooks`, `createHost({ hooks })`, and the bridge that fires the 12 events that already have an emitter; it is described in [docs/HOOKS.md](../HOOKS.md). Not built: the 16 pending emitters, the gates at the six guardrail points, command and HTTP handlers, the hooks registry, explain and doctor, harness adapters and the protocol (H2 to H5). Two readings of this plan changed when it met the code: the loop has no `timed_out` turn state (a timeout is `failed` or `exhausted`), and `session.state_changed` is not a session end (a turn that waits for a person only suspends the session), so `session_end` fires from closing or deleting a session. The goal: every event in the hook table below is a point where a person, a plugin or a deployment can **react** (observe) and, at the guardrail points, **decide** (block, change or approve). The table is taken from a slide of the hook model of a coding-agent harness; the 33 names are transcribed as they are written there. Where this plan describes what a name means, it is my reading of the name, marked *(assumed)* where the slide does not say; confirm those before building.

The rules of the repository apply: `AGENTS.md` (naming, short tests, visible commands), the host-only principle of `docs/HOST.md`, the tenant and visibility model of `docs/AGENT_SESSIONS.md`, and the public-surface rules of `docs/PUBLIC_API.md`.

## The 33 events

| Group | Events |
|---|---|
| Session | `SessionStart`, `SessionEnd`, `Setup` |
| Prompt and turn | **`UserPromptSubmit`**, `UserPromptExpansion`, **`Stop`**, `StopFailure` |
| Tool calls | **`PreToolUse`**, **`PermissionRequest`**, `PermissionDenied`, **`PostToolUse`**, `PostToolUseFailure`, `PostToolBatch` |
| Subagents and tasks | `SubagentStart`, **`SubagentStop`**, `TaskCreated`, `TaskCompleted`, `TeammateIdle` |
| Context and memory | `PreCompact`, `PostCompact`, `InstructionsLoaded` |
| Models | `PreModelSwitch`, `PostModelSwitch` |
| Environment | `ConfigChange`, `CwdChanged`, `DirectoryAdded`, `FileChanged`, `WorktreeCreate`, `WorktreeRemove` |
| User interaction | `Notification`, `MessageDisplay`, `Elicitation`, `ElicitationResult` |

Bold are the six **guardrail points** the slide marks: *screen the prompt* (`UserPromptSubmit`), *gate the call* (`PreToolUse`), *approve it* (`PermissionRequest`), *check the result* (`PostToolUse`), *guard the exit* (`Stop`, `SubagentStop`).

## What exists today

| Piece | State |
|---|---|
| Event stream | About 50 loop event kinds (`AiAgentEventKind`: `request.*`, `turn.*`, `context.*`, `model.*`, `tool.*`, `permission.*`, `ask.*`, `graph.*`, `operation.*`, `job.*`, `control.*`, ...) and 8 session events (`session.created`, `turn.persisted`, ...); `commit` and `observe` delivery classes; feed lines and the trace carry them |
| Observe hooks | `on(kind, handler)` and named helpers (`onTurnEnd`, `onNodeEnter`, ...) on every agent and run; a handler that throws is logged and skipped, never fails the run |
| Deciding points that exist | the **approver** (`AiApprover`, `approveWith`) and the permission pipeline for tool calls, `ask.*` for questions to a person, the **screen** seam (text before it is stored), tool-result **redaction** (`tool.redacted`), the access policy, spend caps |
| A hook already in use | `CommandsHook`: a stdin/stdout script the Claude Code binding installs as that CLI's own `PreToolUse` hook; exit 2 blocks the call and hands the model stderr; it fails closed |
| Host events | `host.onEvent` for the supervised loops (`ran`, `failed`) |
| Missing | any way for a hook to **decide** at a guardrail point in our own loop; hooks configured by a deployment (command or HTTP) rather than written as code; events with no emitter (see the map); a record of what a hook decided |

## Two kinds of hook

- **Observe.** Reacts; cannot change the outcome. Errors are logged and never fail the run (as today). Delivery is fire-and-forget with a timeout, so a slow hook cannot slow a turn (a bounded queue per hook; overflow drops and records a count).
- **Gate.** Sits **in** the flow and returns a decision the harness acts on. Only where the event is a decision point; v1 gates are the six guardrail events. A gate has a timeout and a **failure policy**: *closed* (an error or timeout blocks; the default for the guardrail events) or *open* (an error or timeout lets it through).

Each event in the catalogue has a **capability**: `observe`, `gate` (block), `gate` (modify) or `gate` (answer). Later versions may widen it (for example `PreCompact` or `PreModelSwitch` as a gate); v1 keeps it narrow.

## The decision

One JSON shape, used by an in-process function, a command's stdout and an HTTP response:

```json
{ "decision": "allow | block | ask | defer",
  "reason": "text the model or the person sees",
  "modified_input": {}, "modified_output": "...",
  "additional_context": "text added to the context",
  "continue": true }
```

- `allow` goes on; `block` stops it and the `reason` becomes the refusal (for a tool, the model's tool result; for a prompt, a `request.refused`); `ask` hands the decision to a person through the normal approval route; `defer` means no opinion, the next hook or the normal flow decides.
- `modified_input` (for `PreToolUse`) and `modified_output` (for `PostToolUse`) change what the tool receives or what enters the context; `additional_context` adds text for the model; for `UserPromptSubmit` a modified prompt is the screened prompt.
- `continue: true` on `Stop` or `SubagentStop` means **do not stop: run another step** with `reason` as the instruction. A cap of consecutive continues per turn (default 3) prevents loops.
- A command hook uses the convention `CommandsHook` already has: **exit 0** reads stdout as the decision (empty means allow), **exit 2** blocks with stderr as the reason, any other exit is an error handled by the failure policy.
- Several hooks on one event run in a fixed order (config order); the first `block` wins; modifications chain; `ask` and `allow` combine as the strictest wins (block over ask over allow).
- Every invocation is recorded: events `hook.started`, `hook.completed` (handler, decision, milliseconds) and `hook.failed`, in the trace and the feed, so a decision is auditable.

## Mapping the 33 events to the harness

*Own loop* means the loop in `packages/agent`; the CLI harnesses (`claude_code`, and the experimental `pi` and `codex`) run their own loops and are covered under "Harness adapters". "Exists" means the harness already emits something that carries this; "new" means an emitter is to be added.

### Session

| Event | Our meaning | State | Capability |
|---|---|---|---|
| `SessionStart` | a session is created, or opened by a first turn after a pause, or branched (`source`: create, resume, branch) *(assumed)* | exists: `session.created`; resume and branch sources new | observe; may add context |
| `SessionEnd` | a session is closed or deleted | partly: `session.state_changed`; deletion new | observe |
| `Setup` | one-time setup: the host started, storage migrated, loops started *(assumed)* | new from the host (`start`) | observe |

### Prompt and turn

| Event | Our meaning | State | Capability |
|---|---|---|---|
| `UserPromptSubmit` | a person's message arrives, before it is stored or sent to a model | `request.received` and `request.queued` exist after the fact; a **pre-store gate** is new in the send path of the sessions services | **gate** (block with `request.refused`, or modify the prompt, or add context): *screen the prompt* |
| `UserPromptExpansion` | a skill or command expands into a prompt *(assumed)* | new from the skills registry | observe, or modify |
| `Stop` | the agent is about to give its final answer and end the turn | `turn.ended` exists after the fact; a **pre-exit gate** is new in the `Close` node | **gate** (allow, or `continue` with a reason): *guard the exit* |
| `StopFailure` | a turn ends in failure: model failure, budget exhausted, timeout, canceled | exists: `turn.ended` with a failed, exhausted, timed_out or canceled state, `model.failed` | observe |

### Tool calls

| Event | Our meaning | State | Capability |
|---|---|---|---|
| `PreToolUse` | before a tool call runs, after the model requested it | `tool.calls_requested` then the approval pipeline then `tool.started`; a **pre-run gate** is new in `RunTools`, before the approver | **gate** (block, modify the input, ask): *gate the call* |
| `PermissionRequest` | a call needs permission and would ask a person | exists: `permission.requested`, `tool.approval_requested`; the **approver** is the decision point | **gate** (answer: approve, deny or defer to a person): *approve it* |
| `PermissionDenied` | a permission was denied (by a person, a policy or a hook) | exists: `permission.denied`, `tool.approval_denied` | observe |
| `PostToolUse` | a tool finished successfully | `tool.result` exists after the fact; a **post-run gate** is new in `RunTools`, before the result enters the context (next to redaction, `tool.redacted`) | **gate** (modify the output, block it, add context): *check the result* |
| `PostToolUseFailure` | a tool call failed | exists: `tool.result` with an error, `tool.repair_requested` | observe |
| `PostToolBatch` | every call of one batch has settled, before the next model call *(assumed)* | new: one event per batch from `RunTools` | observe |

### Subagents and tasks

| Event | Our meaning | State | Capability |
|---|---|---|---|
| `SubagentStart` | a delegate starts in a session of its own | new: from the delegate runner (the child `session.created` carries the link already) | observe |
| `SubagentStop` | a delegate is about to finish | new gate in the delegate's `Close`; the same rules as `Stop` | **gate**: *guard the exit* |
| `TaskCreated` | a background task begins *(assumed: our jobs)* | exists: `job.started` | observe |
| `TaskCompleted` | a background task settles | exists: `job.settled` | observe |
| `TeammateIdle` | a member of an agent team goes idle *(assumed)* | **not applicable**: no teams concept; the name is reserved and never fires | reserved |

### Context and memory

| Event | Our meaning | State | Capability |
|---|---|---|---|
| `PreCompact` | before the summarize node compacts the context | new: `context.compacting` from the `Summarize` node | observe (later: gate to add instructions or block) |
| `PostCompact` | after compaction | exists: `context.summarized` | observe |
| `InstructionsLoaded` | instructions, skills or settings text were loaded into the context *(assumed)* | new: from the context build, listing the sources (`context.built` is the neighbour) | observe |

### Models

| Event | Our meaning | State | Capability |
|---|---|---|---|
| `PreModelSwitch` | the effective model of a session or turn is about to change (a setting update, a fallback) *(assumed)* | new: from the settings write and from model resolution | observe (later: gate to veto a model by policy or cost) |
| `PostModelSwitch` | it changed | new; `model.retrying` is the nearest existing signal | observe |

### Environment

| Event | Our meaning | State | Capability |
|---|---|---|---|
| `ConfigChange` | a setting changed in any layer, or a plugin was reloaded | new: from session and type settings writes and the kernel's `registry/changed` | observe |
| `CwdChanged`, `DirectoryAdded` | workspace events of a coding CLI | **harness-dependent**: the own loop has no workspace concept; they fire only from a CLI harness adapter that reports them; otherwise reserved | reserved |
| `FileChanged` | a file the session works with changed | for us the file is an **attachment**: `file.attached`, `file.deleted`, `file.ingested` (new, from the files services); a watched file on disk fires only via a CLI adapter | observe |

### User interaction

| Event | Our meaning | State | Capability |
|---|---|---|---|
| `Notification` | something needs a person's attention: an approval or question is waiting, a turn finished | new: derived from `tool.approval_requested`, `ask.requested` and `turn.ended`, so a UI or a webhook can notify | observe |
| `MessageDisplay` | a message is shown to the person *(assumed)* | exists: `message.appended` (assistant), `model.generated` | observe |
| `Elicitation` | a tool or an MCP server asks the person for input | exists for our asks: `ask.requested`; for MCP elicitation, new in the MCP client | **gate** (answer) later: a hook may answer automatically |
| `ElicitationResult` | the answer arrived (answered, declined, expired) | exists: `ask.answered`, `ask.declined`, `ask.expired` | observe |

**Counts.** Of the 33 events: **12** already have an emitter that carries them (`SessionStart` and `SessionEnd` partly, `StopFailure`, `PermissionRequest`, `PermissionDenied`, `PostToolUseFailure`, `TaskCreated`, `TaskCompleted`, `PostCompact`, `MessageDisplay`, `Elicitation` and `ElicitationResult`); **16** need a new emitter or a new deciding point (`Setup`, `UserPromptSubmit`, `UserPromptExpansion`, `Stop`, `PreToolUse`, `PostToolUse`, `PostToolBatch`, `SubagentStart`, `SubagentStop`, `PreCompact`, `InstructionsLoaded`, `PreModelSwitch`, `PostModelSwitch`, `ConfigChange`, `FileChanged` and `Notification`); **3** are reserved because the concept does not exist in this harness (`TeammateIdle`, `CwdChanged`, `DirectoryAdded`); `WorktreeCreate` and `WorktreeRemove` were reserved and are now emitted by the projects workspace service. Of the six guardrail gates, **five need a new decision point** in the loop or the send path (`UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, `SubagentStop`) and **one plugs into what exists** (`PermissionRequest` is the approver).

## Architecture

- **Event catalogue in code.** A constants module with the 33 names, a payload schema per event (zod), the capability of each, and the mapping to the loop event kinds. The shared home and the literal guards of `AGENTS.md` apply.
- **The dispatcher** (in the agent package): `hooks.run(event, payload)` returns a decision for gate events and nothing for observe events; it owns ordering, timeouts, the failure policy, the continue cap, recording (`hook.*` events) and recursion protection (a hook's own tool calls do not fire hooks).
- **Where each gate sits in the loop:** `UserPromptSubmit` in the send path of the sessions services (before the message is stored); `PreToolUse`, `PermissionRequest`, `PostToolUse` and `PostToolBatch` in `RunTools` and the approval node (a hook decision is one more approver stage, recorded like `auto:budget`); `Stop` in the `Close` node; `SubagentStop` in the delegate runner; `PreCompact` in `Summarize`.
- **Handlers:** an in-process function (a plugin or `agent.gate(event, fn)`), a **command** (a child process, JSON on stdin with the event payload, the decision convention above, an allow-listed environment, a working directory, a timeout, an output cap) and, later, an **HTTP webhook** (POST JSON to an allow-listed URL). A model-based hook (a prompt handled through the side-call helper, with its spend cap) is a later option.
- **Configuration.** A deployment lists hooks in its plugins files (a `hooks` registry like `tools` and `prompts`): `id`, `event`, an optional `matcher` (tool name pattern, or the model, or the session type), the handler, `timeout_ms`, `failure` (`closed` or `open`), and `enabled`. Session-type settings may **only disable** a hook by id (narrow-only, as every other limit); they can never add a command or a URL, because a command hook runs with the host's privileges. `host.explain("hooks")` shows the active hooks and where each came from; `host.doctor()` lists them, warns about a fail-open gate, a command that does not exist, a slow hook, and reserved events configured.
- **Harness adapters.** The own loop gets all events. For the CLI harnesses, the adapter **installs** our hooks into the CLI's own hook settings for the events that CLI supports (generalising what `CommandsHook` does for `PreToolUse` today), so a guardrail also covers a tool the CLI runs itself; events a CLI does not expose are simply not available for it. A table of which events each harness supports is part of the docs; the exact set per CLI needs research before the adapter work.
- **Protocol.** `hooks.list` and `hooks.get` (read-only, tenant admin), a `hooks.watch` subscription, and hook invocations appear in `turns.follow` as the `hook.*` events; the UI shows them on the turn timeline and has a read-only hooks screen first (see `docs/specs/SDK_CLI_API_UI_PLAN.md` and `PROTOCOL_CATALOGUE.md`).

## Safety

- **A command or HTTP hook is code or egress the deployment chooses.** Only deployment configuration can add one. A hook payload carries prompts and tool results, so an HTTP hook sends data out: URLs are allow-listed, payload fields can be selected per hook, and the screen seam is applied before a payload leaves the process unless a trusted command hook opts out.
- **Guardrails fail closed.** The six gate events default to `closed`; a hook that is down blocks rather than lets a call through, as `CommandsHook` does.
- **No infinite loops.** A cap on consecutive `Stop` continues; a hook cannot trigger itself; the number of hook invocations per turn is bounded.
- **Timeouts and caps** on every handler: time, output size, concurrent hooks; a misbehaving hook is disabled for the rest of the turn after repeated failures (recorded).
- **Tenant isolation.** A hook sees only events of the tenants it is configured for; payloads carry the tenant and session ids; `hooks.watch` goes through the same access checks as other subscriptions.

## Phasing

```mermaid
flowchart LR
  H0["H0 catalogue: 33 names, payload schemas, missing observe emitters"] --> H1["H1 dispatcher, decision schema, in-process gates at the 6 guardrail points, hook.* events"]
  H1 --> H2["H2 command and HTTP handlers, hooks registry, explain and doctor, safety limits"]
  H1 --> H3["H3 harness adapters: install hooks into the CLIs, event support table"]
  H2 --> H4["H4 protocol methods, hook events in the feed, UI screen"]
  H2 --> H5["H5 wider gates: PreCompact, PreModelSwitch, Elicitation; model-based hooks"]
```

| Track | Scope | Rough effort with agents |
|---|---|---|
| H0 | The catalogue module and payload schemas; the new emitters (session end and branch, subagent start and stop, tool batch, compacting, instructions loaded, config change, model switch, notification, file events) with tests; guards | 3 to 4 days |
| H1 | Dispatcher, decision schema, the six gates wired in the loop and the send path, in-process API (`agent.gate`), `hook.*` events, recording in the trace; guardrail scenarios through the host (a `PreToolUse` hook blocks a tool, a `PostToolUse` hook rewrites a result, a `Stop` hook forces one more step, a `UserPromptSubmit` hook redacts a prompt, a `PermissionRequest` hook approves) | 5 to 6 days |
| H2 | Command and HTTP handlers, the `hooks` registry and plugins rows, narrow-only session disable, `explain` and `doctor`, safety limits and their tests | 4 to 5 days |
| H3 | Research the hook support of each CLI harness; install hooks into `claude_code`; the support table in the docs | 3 to 4 days |
| H4 | Protocol methods, feed events, UI timeline and read-only hooks screen | 3 days |
| H5 | The widened gates and model-based hooks | later |

## Decisions needed (with a recommendation)

1. **Names.** Our rule makes wire enum values snake_case (`pre_tool_use`). People who know the original names write `PreToolUse`. Recommendation: **snake_case on the wire and in the protocol, PascalCase accepted as an alias on input in configuration files**, one deterministic mapping from the catalogue.
2. **Which events are gates in v1.** The six marked on the slide (recommended); `PreCompact`, `PreModelSwitch` and `Elicitation` later.
3. **Handler types in v1.** In-process and command first, HTTP in H2, model-based later (recommended).
4. **Failure defaults.** Closed for the six gates, open for everything else (recommended).
5. **Events with no meaning here** (`TeammateIdle`, `CwdChanged`, `DirectoryAdded`; `WorktreeCreate` and `WorktreeRemove` are emitted by the projects workspace service since P4). Accept the names in configuration, never fire them, and show them as `reserved` in `doctor` (recommended), so a hook file written for another harness still loads.
6. **Hooks and the CLI harnesses.** Apply our hooks to tools run by `claude_code` through installation into its settings (recommended, H3).
7. **Payload egress.** Screen payloads before an HTTP hook sends them, with an opt-out for a trusted command hook (recommended).
8. **The semantic readings marked *(assumed)* above.** Confirm or correct `SessionStart`, `Setup`, `UserPromptExpansion`, `PostToolBatch`, `TaskCreated`, `TeammateIdle`, `InstructionsLoaded`, `PreModelSwitch` and `MessageDisplay` against the model you took the slide from.

## Risks

- **A gate in the hot path** adds latency to every tool call and every prompt; mitigated by timeouts, a per-event matcher so most calls run no hook, and observe hooks never blocking.
- **Interplay with the approver.** Two decision systems for permission would confuse; the hook is one more stage of the existing approver, never a second path.
- **Replay and the trace.** A decision that modified an input or output must be recorded so a replay of the stored context is byte-stable and explains itself; the stored context holds the modified value and the `hook.*` event holds the original.
- **CLI variance.** The hook model of each CLI differs and changes; the support table and an adapter test per CLI keep it honest.
- **Scope.** Thirty-three events is a lot of emitters; H0 and H1 deliver the six guardrails first, the rest follows by group.

## Not in the first version

A hook marketplace, hooks defined by a tenant or a person at run time, hooks that call models, hooks that spawn sub-agents, and hook-driven control of the model choice.

## Acceptance

One scripted run through the host, with the own loop and a scripted model: a `UserPromptSubmit` hook redacts a secret in the prompt, a `PreToolUse` hook blocks a shell command and rewrites another, a `PermissionRequest` hook approves a read and defers a write to a person, a `PostToolUse` hook redacts a result, a `Stop` hook forces one extra step and then lets the turn end; the turn's trace shows each `hook.*` event with its decision, the feed streams them, and `doctor` lists the hooks with their failure policies.
