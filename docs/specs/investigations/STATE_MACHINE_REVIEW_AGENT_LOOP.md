# State-machine review: the agent loop, harnesses and core generation (agent-harness @ 5ff82bc)

Status: investigation, read-only (2026-12-03, branch `feature/review-agent-loop`). Nothing in `packages/` was changed. Not indexed in `docs/specs/README.md` (the lead does that at merge).

Question: does the architecture follow state-machine-like patterns (enum states, `switch`, no rogue booleans)? Area: `packages/agent/src`, `packages/harnesses/src`, and the parts of `packages/core/src` the loop depends on (generation, reasoning, errors, ask, ContextComposition). Paths below are relative to `packages/`. "By reading" means I read the code and did not run it; "counted" means a script produced the number (scripts: `/tmp/ah/rev-agent-count.cjs`, `/tmp/ah/rev-agent-guard.cjs`, regex based, no TypeScript AST).

## Top 5 findings

1. **Four near-identical "outcome + nullable payload" records, and only one of them checks the invariant.** `AiGraphResult` (agent/src/engine/Graph.ts:114), `AiHarnessEnd` (agent/src/harness/Signals.ts:167), `AiNodeOutput` (agent/src/engine/Node.ts:72) and `AiAgentResponse` (agent/src/Response.ts:52) each carry `status|outcome` plus `error`, `exhaustedBy`, `reason`, `cause`, `suspension`, `answer` as nullable fields. Only `AiAgentResponse` has a `superRefine` saying "error is set exactly when failed" and so on (Response.ts:100-131); the other three rely on two hand-written construction sites (Graph.ts:875, Drive.ts:705). The type allows `failed` with no error, `completed` with a suspension, and so on. Fix: one discriminated union `AiTurnEnd` on `status`, shared by all four. Effort M, bug risk low now, maintainability high.
2. **A real bug that comes from the boolean pair `AiEnding {failed, canceled}`:** the harness path builds it with only `failed` (agent/src/harness/Drive.ts:690), the graph path with both (agent/src/engine/Graph.ts:864). `Close` leaves the "Request canceled" assistant message only when `ending.canceled` (default/nodes/Close.ts:45). So a canceled turn on Pi, Claude Code or Codex (all driven by `drive`) ends without that message, while a canceled turn on the own graph has it. By reading; the only test of the text is on the graph (tests/agent/EngineGraph.test.ts:330). Fix: replace the two booleans with `kind: AiTurnOutcome`. Effort S, bug risk now.
3. **A `cancel()` that returned `true` can be silently lost when the turn suspends.** `Graph.walk` returns `this.suspended(...)` as soon as a node reports `Suspended` (engine/Graph.ts:459), before any cancel gate; `suspended()` calls `settleSteers` but never `announceCancel`/`settleCancel` (Graph.ts:783-826), and `Approval.run` (default/nodes/Approval.ts:134-196) and `Ask` do not look at `step.cancellation` before they add to `waiting`. `AiAgent.resume` then builds a fresh `AiCancellation` (Agent.ts:758). So the cancel gets no `control.accepted`, no `control.rejected`, and no effect on the resumed turn. By reading; not reproduced. Fix: settle (or carry) the cancel in `suspended()`; pin with a test of cancel-during-approval-with-suspend. Effort S.
4. **0 of 28 `switch` statements in these three packages end in `assertNever`** (counted), and the exhaustive `switch` the recent phases use (31 `assertNever` mentions in 9 files, all in `host`, `sessions`, `plugin-commands`) never reached the loop. Five of the 28 are over a union in a `void` or loop context where TypeScript does not enforce exhaustiveness, so a new case is silently dropped: `harness/Drive.ts:592` (13 signals, inside `while (true)`), `Drive.ts:227` and `:259`, `hooks/Recorder.ts:11`, `core/src/generation/Streaming.ts:164`. The 34 comparisons of `AiTurnOutcome` / `AiOutcome` are all `===` ladders in 11 files, and the "no cause" list `Completed || Suspended` is written out three times (Cause.ts:525, Response.ts:38, Response.ts:103). Effort S per site; add the guard in section 6.
5. **`AiEdge` encodes seven edge kinds in three booleans and three nullable fields**, and the routing code is a ladder over them (agent/src/engine/Graph.ts:128-146 and `chosen`, 522-575): `alsoRule`, `default`, `assist`, `offer`, `outcome`, `source`. `Choice.by` re-derives a string enum (`"assistant" | "default" | "rule"`) from them (Graph.ts:167-169). Impossible: `assist && default`, `assist && offer !== null`, `outcome !== null && offer !== null`. Fix: `AiEdgeKind` as a discriminated union (`rule | offer | offer_rule | default | assist | assist_exit | outcome`). Effort M. Runners-up in section 2: `AiHostDecided` (`approved`, `automatic`, `ends`), `AiCliExit` (spawn failure and signal kill both `code: null`), `AiPermissionSettings.autonomous` (a fourth mode hiding as a boolean), `AiCall` (five fields for one lifecycle).

What is already good (section 5): the tool-call machine (`AiToolCallState` plus `whyNot`, tools/Call.ts), the turn outcome enum with explicit `Suspended`, the control-command lifecycle (accepted, applied, rejected), `hold()`'s precedence rules, the `SkillExpansion` union with `assertNever` in sessions.

## Counts

| Measure | Number | How |
|---|---|---|
| Files / lines scanned | 285 files, 46,861 lines (non-test `.ts` in agent/src, harnesses/src, core/src) | script |
| `switch` statements | 28 | script |
| ... with `default: assertNever(...)` | **0** | script |
| ... with `default: throw` | 2 (OpenAiChat.ts:68, OpenAiResponses.ts:102) | script |
| ... with another `default` | 17 (7 record `unrecognised` for foreign wire input: ClaudeCode x3, Codex x2, Pi x2; the rest return `null`, `[]`, `0`, or a catch-all) | script + reading |
| ... with no `default` | 9 (4 exhaustive through a non-void return type: Normaliser.ts:107, Host.ts:610, Anthropic.ts:390, OpenAiResponses.ts:280; **5 not enforced**: Drive.ts:227, :259, :592, Recorder.ts:11, Streaming.ts:164) | script + reading |
| `noFallthroughCasesInSwitch` / `noImplicitReturns` in tsconfig.base.json | on / not set | reading |
| `assertNever` outside the three packages | 31 mentions, 9 files (host, sessions, plugin-commands) | grep |
| `assertNever` copies | 2: core/src/Never.ts:5 and apps/agent-harness-app/src/lib/Never.ts:5 (same signature) | grep |
| `if / else if` chains of >= 3 branches on one subject (literal or enum member) | 9 (state-like: Graph.ts:842 `status`, Cause.ts:462 `dimension`; the rest lexical or content-part kinds) | script |
| `===` / `!==` of `AiTurnOutcome` or `AiOutcome` members | 34 in 11 files; 0 in a `switch` | grep |
| State-ish compares against a string literal vs an enum constant | agent: 51 vs 94; harnesses: 50 vs 6; core: 94 vs 13 (most literals are content-part `kind === "text"`, a legitimate zod discriminator) | grep |
| Types / zod objects with >= 1 boolean member | 66 (38 type or interface, 28 zod) | script |
| ... with >= 2 booleans | 21 | script |
| ... with >= 3 booleans | 10 | script |
| Types / zod objects with >= 2 nullable members | 61 (260 nullable members); 40 with >= 3 | script |
| ... with a `status`/`outcome`/`state` member and >= 2 nullable members | 8 (plus `AiAgentResponse`, missed by the script because of its `z.preprocess` wrapper) | script |
| Spellings of "the discriminant field" for state-like unions | 6: `signal` (harness signals), `type` (CLI events, process exit), `kind` (host items, tool outcomes, events), `status` (turn end), `outcome` (node output, call outcomes), `verdict` | reading |
| Hand-written terminal-state lists | `Completed \|\| Suspended` x3 (Cause.ts:525, Response.ts:38, :103); `Denied \|\| Failed` x3 (Close.ts:60, RunTools.ts:104, ToolHooks.ts:162); `aiJobStateTerminal` is `!== Running` (tools/Jobs.ts:25) | grep |
| Wire strings outside `AiErrorCode` | `approval_timeout`, `approver_failed` (x2 each: Approval.ts:451,454; Host.ts:543,548), 5 `stream_out_of_order`-family codes in core/src/generation/Streaming.ts (9 uses), `tool_error`, `not_approved`, `call_unidentified` | grep (AGENTS.md says wire strings have one home) |

## 1. Catalogue of state machines

Legend: **E** = explicit enum and transition function; **P** = enum exists, transitions are spread; **I** = implicit (booleans, nullable fields, array membership).

| Entity | States | Where | Kind |
|---|---|---|---|
| Tool call | pending, awaiting_reply, replied, running, succeeded, failed, denied, canceled | tools/Call.ts:28-120 (`AiToolCallState`, `whyNot`, `aiToolCallMoved`) | **E**, the best in the repo |
| Turn outcome | completed, exhausted, failed, canceled, suspended | records/Outcome.ts:18 | **E** enum, **P** transitions (ladders in Graph.end, Drive.finish, causeOfEnd, Response) |
| Node outcome | success, failed, canceled, suspended | engine/Node.ts:46 (`AiOutcome`) | **E** enum; invariant "waits exactly when it suspends" checked in `aiNodeOutput` (Node.ts:83) |
| Loop run (graph walk) | entry, node running, routing, ending, suspended, resumed | engine/Graph.ts:403-520 | **P**: a `for(;;)` with `node`, `edgeId`, `offers`, `routedFrom` locals |
| Model call (AiCall) | idle, driven, cancel requested, ended, errored, canceled | core/src/generation/Call.ts:160-173 | **I**: `events`, `driven`, `cancelRequested`, `wasCanceled`, `outcome` |
| Model call in the loop | requested, deltas, generated or failed or (canceled: no event) | engine/ModelCall.ts | **P**, event pair has a gap (section 4) |
| Recovery | first try, shrunk retry, escalated retry, told model, failed | engine/Recovery.ts:80-155 | **I**: sequence of `if` and local `error`/`current`/`cutOff` |
| Stream assembly | receiving, stopped, usage seen, finished, spent (failed) | core/src/generation/Streaming.ts:123-300 | **I**: `stopReason`, `usage`, `failure` nullable trio |
| Cancellation | none, requested, announced, applied or rejected | engine/Step.ts:46, engine/Transcript.ts:122-185 | **P** (reason null, `commandId` null, `repeats` counter) |
| Steering (inject, redirect) | pending, announced, applied or rejected; inbox open or closed | engine/Steering.ts:55, Graph.ts:715-780 | **P** (`commandId` null, `closed` boolean) |
| Suspension / resume | running, suspended(waiting), resolved by answer / expired / cancel / redirect | records/Suspension.ts, Graph.ts:783, Turn.ts | **E** union for what arrives (`AiResolution`), **I** for "is suspended" (response status + nullable `suspension`) |
| Approval of one call | permission verdict, hook, standing yes, hold: decision / canceled / timed out / broke | default/nodes/Approval.ts, tools/Permissions.ts:150 | **P**: class union `Decision \| Canceled \| TimedOut \| Broke` (Approval.ts:55-78) with `instanceof` ladders |
| Hold (a person is asked) | answered, expired, stopped, broke | core/src/ask/Hold.ts:20-35 | **E** (class union), good |
| Tool batch | running, stopped (cancel), closed | tools/Execution.ts:121 (`stopped`, `closed`, `waiting`, `finished`) | **I** |
| Background job | running, succeeded, failed, canceled, lost | tools/Jobs.ts:15 | **E** enum; terminal test is `!== Running` |
| Turn jobs wrapper | open, ended | Jobs.ts:32-90 (`ended`, `started`, `done` sets) | **I** |
| Side call alongside the loop | started (`background`), joined, or moved to `deferred` | engine/Step.ts (two arrays), default/nodes/Afterwards.ts:41 | **I**: state is "which array holds the promise" |
| Harness signal stream | model_started ... harness_end | harness/Signals.ts, harness/Drive.ts:480-630 | **P**: union of 13 signals; legal order implicit |
| Harness (CLI) process | spawned, running, draining, stdout closed, exited, timed out, aborted, spawn failed | harness/cli/Process.ts:104-190 (`stdoutClosed`, `exited`, `exitCode`, `spawnError`, `aborted`, `timedOut`, `graceEnds`) | **I** |
| CLI message assembly | no message, open message, flushed | harness/cli/Normaliser.ts:36-110 (`id`, `raw`, `parts`, `usage`, `stop`) | **I** |
| CLI host inbox | string line, `{type:"exit"}`, `{type:"stopped"}`, host items | harness/cli/Harness.ts:400-445 over `AsyncQueue<unknown>` | **I** (string or tagged object, cast) |
| Graph composition | built, validated, run | engine/Graph.ts:999-1100 (`build` validates reachability) | **E** (validation up front) |
| Hook invocation | started, completed, failed(timedOut, blocked) | hooks/Dispatcher.ts:90-120 | **P** (kind union, with two booleans on `failed`) |
| Compaction (`Summarize`) | below threshold, summarised, failed this turn | default/nodes/Summarize.ts | **E-by-record**: state read from `AiSummarized` / `AiSummaryFailed` messages, idempotent |
| Reasoning replay | none, own, own_signed | core/src/reasoning/Adapter.ts:24 | **E**, but shadowed by a boolean (section 2.9) |
| Text-tool-call repair | no markup, parsed, leaked marker only, unparseable | core/src/generation/TextToolCalls.ts:42 (`found`, `problem`, `calls`) | **I** |
| Skill mention expansion | unchanged, expanded, truncated | sessions/src/Commands.ts:113 (`SkillExpansionKind`) | **E**, with `assertNever` |
| Context composition | per-part kind buckets | core/src/ContextComposition.ts:60-125 | not a lifecycle; `else` swallows new part kinds |

### The loop run

```mermaid
stateDiagram-v2
    [*] --> Entering: walk(start)
    Entering --> Gate: node chosen
    Gate --> Ended_canceled: cancel requested (before a model call)
    Gate --> Ended_exhausted: budget spent (steps, tokens, cost, seconds)
    Gate --> NodeRunning
    NodeRunning --> Suspended: node says suspended (no gate, no closer)
    NodeRunning --> Redirected: success and redirect pending
    NodeRunning --> NodeRunning: answered while inject pending (same node again)
    NodeRunning --> Routing: success
    NodeRunning --> Ended_failed: node failed
    NodeRunning --> Ended_canceled: node canceled
    Routing --> Gate: edge to node
    Routing --> Ended_completed: END.completed
    Redirected --> Gate: closer answers open calls, new message, entry
    Suspended --> [*]: AiSuspension returned
    Ended_canceled --> [*]
    Ended_exhausted --> [*]
    Ended_failed --> [*]
    Ended_completed --> [*]
```

Transitions live in `AiGraph.walk` (Graph.ts:403-520) and `end` (Graph.ts:829). The state is not a value: it is the pair (`node`, `edgeId`) plus which `return` was reached. The outcome is an enum, but the result type does not follow it (finding 1).

### Tool call (explicit, already a machine)

| From | To | Rule (tools/Call.ts:72-86) |
|---|---|---|
| pending | awaiting_reply, replied, running | forward only (`ORDER`) |
| awaiting_reply | replied, running | forward only |
| replied | running | forward only |
| running | succeeded | only a running call succeeds |
| pending, awaiting_reply | denied | denial while a person is asked |
| any open | failed, canceled | always allowed |
| succeeded, failed, denied, canceled | nothing | "an ended call never moves" |

The call is a view computed from the transcript (records/Calls.ts:23); `awaiting_reply` exists only in events and is never stored, so the legal order of `tool.approval_requested` then `accepted | denied` is checked against a derived copy.

### Harness process

```mermaid
stateDiagram-v2
    [*] --> Running: spawn
    Running --> Running: stdout line
    Running --> Draining: exit seen, pipe still open (grace 2 s)
    Running --> StdoutClosed: stdout close
    StdoutClosed --> Exited: exit
    Draining --> Exited: grace over
    Running --> TimedOut: deadline + held
    StdoutClosed --> TimedOut: deadline + held
    Running --> Aborted: AbortSignal (generator returns, no exit item)
    Running --> SpawnFailed: error event (thrown after cleanup)
    Exited --> [*]: yield exit(code)
    TimedOut --> [*]: yield exit(null, timedOut)
    Aborted --> [*]: no terminal item
    SpawnFailed --> [*]
```

All of this is seven `let` locals in `runProcess` (agent/src/harness/cli/Process.ts:104-154). Note the asymmetry: three endings yield an `AiCliExit`, one (`Aborted`) yields nothing, one (`SpawnFailed`) throws and is turned back into `aiCliExit(null, "Error: ...")` by `pump` (Harness.ts:461), so a kill by signal and a spawn failure are both `code: null, timedOut: false`.

### Suspension and resume

```mermaid
stateDiagram-v2
    [*] --> Running
    Running --> Suspended: node returns waiting[] (Approval, Ask)
    Suspended --> Running: answer(approved or not, replies)
    Suspended --> Running: expired (approval: denied by timeout and failed; question: told unanswered)
    Suspended --> Ended_canceled: cancel resolution
    Suspended --> Running: redirect (waiting calls abandoned, message said, from entry)
    Running --> [*]
```

`AiResolution` (records/Suspension.ts:128) is a proper union, `aiResolutionKind` maps it to `"answer" | "expired" | "cancel" | "redirect"` strings, and Agent.ts:760 compares with `=== "cancel"`.

## 2. Rogue boolean and nullable-field clusters

Severity: **B** = a bug follows now, **M** = maintainability.

| # | Cluster | file:line | States it really encodes | Impossible combinations it allows | Proposed type and transitions | Sev |
|---|---|---|---|---|---|---|
| 2.1 | `AiEnding {reason, failed, canceled}` | engine/Step.ts:110-121; built at Graph.ts:760, 864, Drive.ts:690 | closed (redirect), failed, canceled, other ending | `failed && canceled`; and the harness path forgets `canceled` (finding 2) | `AiEnding = { kind: AiTurnOutcome \| "redirected", reason }`; `Close` does `switch (ending.kind)` with `assertNever` | **B** |
| 2.2 | `AiGraphResult`, `AiHarnessEnd`, `AiNodeOutput`, `AiAgentResponse`: `status` + `error`, `exhaustedBy`, `reason`, `cause`, `suspension`, `answer`, `context` | Graph.ts:114; Signals.ts:167; Node.ts:72; Response.ts:52 | one of completed(answer), exhausted(dimension), failed(error), canceled(reason), suspended(suspension) | any status with any subset of payloads; `AiHarnessEnd` has no check at all, Drive.finish patches "failed with no error" (Drive.ts:667) | `AiTurnEnd` discriminated on `status`: `completed {answer}`, `exhausted {exhaustedBy}`, `failed {error}`, `canceled {reason}`, `suspended {suspension}`, with `cause` required for the last four non-suspended and `reason` derived. One type for graph, harness and response; the zod schema becomes a `discriminatedUnion` | M (large payoff) |
| 2.3 | `AiEdge {alsoRule, default, assist, offer, outcome, source}` | Graph.ts:128-163, `chosen` 522-575, `afterRouting` 618-665 | rule, offer, offer+rule, default, assist (into `assistant_routing`), assist exit, engine outcome edge | see finding 5 | `AiEdge = { id, route, label } & ({kind:"rule"} \| {kind:"offer", offer} \| {kind:"offer_rule", offer} \| {kind:"default"} \| {kind:"assist"} \| {kind:"assist_exit", source} \| {kind:"outcome", outcome})`; `Choice.by` becomes an `AiChoiceBy` const | M |
| 2.4 | `AiHostDecided {approved, automatic, duration, ends}` and `AiApprovalDecided {approved, automatic, by, duration}` | harness/Host.ts:102-117; Signals.ts:98-110 | allowed by policy, allowed by person (for a duration), denied by rule, denied by person (turn ends canceled), denied by timeout (failed), denied because the hold broke (failed) | `approved && ends !== null`; `automatic && ends !== null`; `duration !== null && !approved`; `by` as a string that is sometimes a sentinel (`"timeout"`, `"approver"`, `"nobody"`, `rule:...`, `policy:...`) | `AiApprovalVerdict = {kind:"allowed", source:"policy"\|"rule"\|"standing"\|"person", by, duration} \| {kind:"denied", source, by, reason, ends: AiHarnessEnd \| null}`; `by` splits into `source` enum plus `actor` | M, and the same literals are duplicated in Approval.ts and Host.ts (below) |
| 2.5 | `AiAnswer {outcome, approved: boolean \| null, replies, duration}` | core/src/ask/Answers.ts:44-71 | approval yes, approval no, question answered, declined | `approved` set on a question, `approved === null` on an answered approval (both caught at runtime by `checkAnswer`, not by the type); callers coerce `!!answer.approved` (Approval.ts:427, 485; Host.ts:517) so a decline and a "no" collapse | union on `outcome`: `approval {decision: "approved"\|"denied"}`, `replies`, `declined` | M |
| 2.6 | `AiCliExit {code: number \| null, stderr, timedOut}` | harness/cli/Process.ts:23-35 | exited(code), killed by signal, timed out, spawn failed (via `pump`) | `code === null && !timedOut` means two different things, told apart only by stderr text; abort yields no value | `AiCliExit = {kind:"exited", code} \| {kind:"signaled", signal} \| {kind:"timed_out"} \| {kind:"spawn_failed", error} \| {kind:"aborted"}`; `runProcess` always yields exactly one | **B-ish**: Normaliser.end reports a spawn failure as "ended (exit code null) without a result" |
| 2.7 | `AiCall`: `events`, `driven`, `cancelRequested`, `cancelReason`, `wasCanceled`, `outcome` | core/src/generation/Call.ts:160-173 | idle, driven, cancelling, ended, errored, canceled | `wasCanceled` is `outcome?.kind === Canceled`; `done` and `driven` can both be true between `outcome=` and `release()` | `state: {tag:"idle"} \| {tag:"driven"} \| {tag:"cancelling", reason} \| {tag:"settled", result}` with one `transition()` | M |
| 2.8 | `AiPermissionSettings {mode, autonomous}` | tools/Permissions.ts:46-56, `aiPermissionSettingsEffectiveMode` 78 | manual, auto, bypass, **autonomous** (never asks, ignores ask rules; bypass still honours ask rules, Permissions.ts:131-148) | `autonomous: true` with `mode: "manual"`; the request type forbids widening to autonomous with a special-case string error (Permissions.ts:102) | add `Autonomous` to `AiPermissionMode`; `aiPermissionModeStrictness` (Permissions.ts:43) is already a total map and would carry it | M |
| 2.9 | `reasoningReplay: boolean` beside `replay: none\|own\|own_signed` | core/src/models/Capabilities.ts:277, 308, 494; core/src/Client.ts:429; reasoning/Adapter.ts:24 | model card says "replay or not", adapter says none / own / own_signed | card `true` with adapter `none` (or the reverse) is two sources of truth for one decision; the client applies the boolean first, then the adapter | give the model card `reasoningReplay: ReasoningReplay` (enum) and make the adapter default to it | M |
| 2.10 | `HookVerdict {continue, continueCapped}`; `HookRecord(failed) {timedOut, blocked}` | hooks/Dispatcher.ts:119-137, 90-110 | stop, continue, continue-but-capped; failed by throw, by timeout, closed (blocked) | `continueCapped && !continue` (the doc says capped means "asked to continue"); `timedOut` and `blocked` give four states, three meaningful | `stop: "stop"\|"continue"\|"capped"`; `failure: "threw"\|"timed_out"\|"blocked_on_timeout"` | M |
| 2.11 | `AiGraphStep {suspend, approver, approvalTimeout, waitSeconds, askTimeout}` | engine/Step.ts:173-216; Approval.ts:247, 253; Ask.ts:117, 146 | wait mode: deny-all, hold-then-deny, suspend, hold-then-suspend | all four are legal but unnamed: each reader recombines `suspend && approver === null` | `AiWaitMode` enum, computed once by `start` | M |
| 2.12 | `AiGraphStep` as a whole: 17 nullable members "for the closer only" (`ending`), "for assistant_routing only" (`offers`, `routedFrom`), `enteredBy` | engine/Step.ts:147-262; `walk` copies the step with different nulls for each node (Graph.ts:448) | the node-entry frame vs the turn services | a closer with `ending: null` (Close falls back to `aiEnding("closed")`, Close.ts:43); a model node with `ending` set | split `AiTurnServices` (written once) from `AiNodeFrame {enteredBy, offers, routedFrom, ending}` | M |
| 2.13 | `ParsedToolText {found, text, calls, problem}` | core/src/generation/TextToolCalls.ts:42-50 | no markup, calls found, leaked marker only, unparseable | `found: false` with calls or a problem; `problem !== null` with calls | `{kind:"none"} \| {kind:"calls", calls, text} \| {kind:"marker_only", text} \| {kind:"unparseable", problem}` | M (small) |
| 2.14 | `AiToolBatch {stopped, closed, waiting, finished, wake}` | tools/Execution.ts:121-147 | running, stopped by cancel, closed | `stopped` is a public mutable boolean read by RunTools (RunTools.ts:174) after the generator ends; `close()` does not set it | `state: "open"\|"stopped"\|"closed"` | M (small) |
| 2.15 | Process locals | harness/cli/Process.ts:104-154 | see diagram above | `spawnError !== null && !exited` (guarded only because the error handler sets both); `exited && !stdoutClosed` is a legal state named by `graceEnds` | an `AiProcessPhase` const and one `advance(event)` function | M |
| 2.16 | `Normaliser {id, raw, parts, usage, stop, index}` | harness/cli/Normaliser.ts:50-90 | no message, open message | `id !== null` with `parts.length === 0` is treated as "no message" by `flush` (Normaliser.ts:204); `delta()` drops deltas silently when `id === null` (Normaliser.ts:198) | `message: null \| {id, raw, parts, usage, stop, index}` | M (small) |
| 2.17 | `AiAgentRun {finished, task}` and the `later` record whose key `settle` is state | agent/src/Run.ts:62, 84, 121-126; Agent.ts:1065 | not started, running, done, done-with-side-calls-running | `done` is `task !== null && finished`; `cancel()` asks `"settle" in this.later`, key presence as a flag | `phase: "idle"\|"running"\|"done"\|"settling"` | M |
| 2.18 | `Summarize {over, overRatio, count}` thresholds | default/nodes/Summarize.ts:57-100 | always, by tokens, by ratio, lower of two | three nullables whose 8 combinations are 4 policies | `AiCompactionThreshold` union | low |
| 2.19 | `registryAgentSource` graph choice | host/src/Host.ts:620-621 | harness, explicit graph, session-type graph, default | `agent.harness === undefined && agent.graph === undefined && kind !== null ? ... : null` ladder | `AiGraphSource` enum | low |

Retryable: `retryable: boolean` on `AiCallError` (core/src/Errors.ts:36), `AiToolError` (tools/Contract.ts:39) and `AiTurnCause` (records/Cause.ts:193) is **stated, not derived** on purpose (the comment at Errors.ts:28 says the binding knows better). It allows `kind: "canceled"` with `retryable: true`. I count this as acceptable but worth one `superRefine` ("canceled and content_filter are never retryable"). `AiCallError.partial` also changes meaning with `code` (a canceled stream's text vs the cut-off tool call of `output_truncated`, Errors.ts:30-31).

## 3. Strings and ladders instead of `switch` + `assertNever`

| Site | What | Risk |
|---|---|---|
| Graph.ts:842-850 (`end`) | `if status === Canceled ... else if Exhausted ... else if Failed` with no `else`; `exhausted ?? "steps"` uses a string literal instead of `AiBudgetDimension.Steps` (Graph.ts:846) | a sixth outcome is silently treated like completed |
| Drive.ts:655-690 (`finish`), records/Cause.ts:520-545 (`causeOfEnd`), Response.ts:38 and :103 | the same ladder written four more times; `causeOfEnd` ends in a catch-all `internal_error` | five hand copies of one switch |
| Delegates.ts:359-383 (`outcomeOf`) | `switch (response.status)` over **string literals** (`"completed"`, `"canceled"`, ...) with `default:` meaning `failed` | a new status becomes "subagent_failed"; also not `AiTurnOutcome.*` |
| Drive.ts:592 (13 signals), 227, 259; hooks/Recorder.ts:11; Streaming.ts:164 | `switch` over a union, no default, in a void or loop context | a new signal or delta is ignored, and in `consume` the loop just reads the next one |
| `Verdict = "allow" \| "ask" \| "check" \| "deny"` (Permissions.ts:130) | a bare string union, compared with `===` at Approval.ts:153, 159, 163 | no `as const` object, no exhaustive switch; falls through to the person-ask path for anything else |
| `onDeny`: `z.enum(["end_turn","tell_model"])` (records/AgentConfig.ts:68) but `z.string()` in Request.ts:52 and `string` in `AiGraphStep` (Step.ts:194), compared with `=== "tell_model"` (Approval.ts:286) | one setting, three types | a typo in a request is accepted and means `end_turn` |
| `Choice.by: "assistant" \| "default" \| "rule"` (Graph.ts:167-169) | literal union | low |
| `AiCliResult.kind: string` (harness/cli/Events.ts:79) compared with `"max_turns"`, `"budget"` (Normaliser.ts:300, 314) | stringly typed foreign state, mapped in the middle of `end()` | a binding that spells it differently fails with `cli_<kind>` |
| `aiResolutionKind` returns `"answer" \| "expired" \| "cancel" \| "redirect"`; Agent.ts:760 compares `=== "cancel"` | a union that is not exported as a const | low |
| `aiJobStateTerminal(state) = state !== Running` (tools/Jobs.ts:25) | negative terminal test, the opposite of `ENDED` in Call.ts:54 | adding `queued` or `paused` makes it terminal |
| ContextComposition.ts:80-125 | if/else chain on `part.kind` whose final `else` counts text, reasoning and **any new kind** as the message's own role; `message.role.value === "assistant"` as a literal | a new content kind is billed to the wrong bucket |
| core/src/Tokens.ts:56 | `default: return 0` over part kinds | a new part kind counts as 0 tokens |
| harnesses/.../OpenAiChat.ts:219 | `default: return []` over internal `AiDelta` kinds | a new delta kind vanishes on the gateway |
| Signals.ts (13 `signal: "model_started"` ... literals in `aiModelStarted` etc.), host items `kind: "asked"`, CLI events `type: "init"` | not constants, six field names for the discriminant | low; the `AiErrorCode`/`AiAgentEventKind` rule in AGENTS.md is not applied here |
| `AiToolOutcome.kind` literals `"completed"`, `"failed"`, `"deferred"` (RunTools.ts:321, Execution.ts:267) | `answeredBy` maps `deferred` to a failure with `DeferralUnavailable` ("until phase 5") | fine, but a switch would show the unfinished state |
| Generate.ts:130-142 | stop reasons handled by two `if`s, `isFinal` (default/Rules.ts:22) by another, Cause.ts:489 by a third, Normaliser.ts:216 by a fourth | no single table "stop reason to loop action" (see 4.8) |

Defaults that are **right** and should stay: ClaudeCode.ts:315-329, 356-399 and Codex.ts:265, 332 record `unrecognised` instead of dropping foreign wire shapes. Pi's `update()` default (Pi.ts:326) returns `[]` silently, which is the one inconsistency inside that family.

## 4. Illegal transitions, races, ordering, idempotence

| # | Issue | Evidence | Severity |
|---|---|---|---|
| 4.1 | **Cancel lost on suspend** (finding 3) | Graph.ts:459 vs 783-826; Approval.ts:134-196 has no `cancellation.requested` check, whereas RunTools.ts:78 does; Agent.ts:758 | B |
| 4.2 | **Harness cancel ends without the canceled message** (finding 2) | Drive.ts:690 | B |
| 4.3 | **Model call cancel has no terminal event.** `callModel` emits `model.requested`, then `model.generated` or `model.failed`, and "a cancel is returned, and not announced" (ModelCall.ts:12-15, 49). A subscriber sees a `model.requested` that never closes; the event catalogue has no `model.canceled` and no table of legal successors (events/Kinds.ts:1-60 documents order only in prose). | by reading | M |
| 4.4 | **Double `tool_ended` from a harness.** `toolStarted` is guarded ("a harness may say so twice", Drive.ts:360) but `toolEnded` is not: until `flush` writes the batch, the call still reads `running`, so a second `tool_ended` emits a second `tool.result`; after `flush` it reads `succeeded` and `aiToolCallMoved` throws "an ended call never moves", which fails the turn. | Drive.ts:372-405, 428-445; by reading | B (a misbehaving harness only) |
| 4.5 | **Idempotence of `instructions_loaded`.** "Once a turn" is a module-level `WeakSet<TurnHooks>` (default/nodes/Generate.ts:45). A resumed turn gets a new `TurnHooks`, so the hook fires again after each suspension. | by reading | low |
| 4.6 | **`job.settled` can follow `turn.ended`.** `AiTurnJobs.settled` checks `ended`, then `await`s `emit` (Jobs.ts:96-117); the turn can end during that await, and the emitter's lock only orders by `seq`, so the event carries a higher `seq` than `turn.ended`. Also a job announced with `job.started` is never `job.settled` when the steer is refused (Jobs.ts:108-111). | by reading | low |
| 4.7 | **Duplicate approval logic in two places.** `Host.approve` (harness/Host.ts:487-566) re-implements `Approval`'s `Decision / TimedOut / Broke` handling with the same strings (`"timeout"`, `"approver"`, `approval_timeout`, `approver_failed`) and the same decline cause. They are not in `AiErrorCode`. A rule changed in one will drift. | Approval.ts:451-454 vs Host.ts:541-549 | M |
| 4.8 | **`context_window` stop reason is converted to an error in three places** (core/src/bindings/bedrock/Converse.ts:373, generation/Streaming.ts:233, operations/Call.ts:231) and the loop relies on that ("Nor does `context_window` from a binding that uses the stream assembler", default/Rules.ts:18). A binding that does neither would return a generation that `isFinal` calls "not final", and the loop asks again until the budget is spent. | by reading; I did not check each binding | low to B |
| 4.9 | **`Close` for "ended before this node ran"** treats `Denied` and `Failed` as one set (Close.ts:60, RunTools.ts:104): fine today, but `canceled` calls that already hold a result are not in that set and are moved again by `aiToolCallMoved` (which refuses ended calls). Reachable only if the transcript has a `canceled` call and the closer runs again (resume after cancel). | by reading | low |
| 4.10 | **Steer vs model call.** Documented and sound: a steer is applied at a boundary, an answer given while an inject waits is never final (`answeredWhileInjected`, Graph.ts:715-732), `redirect` is applied only after a `success` node (Graph.ts:463). A redirect that arrives during a `failed` node is rejected via `settleSteers`. No issue found. | | ok |
| 4.11 | **Approval vs timeout vs cancel.** `hold()` resolves the races in the open: answer beats stop in the same tick (Hold.ts:75-100), an answer that lands with the timer wins (Hold.ts:100-114). No issue found. | | ok |
| 4.12 | **Recovery vs live.** Recovery never appends the partial message (Recovery.ts:20-30), counts only the retry's usage, and makes at most one shrink plus one escalation; a retry that is canceled returns the cancel. One quirk: after a successful escalation the original `model.failed` is never emitted (`retryWithout` suppresses it), so only `model.retrying` tells a subscriber why. Intended. | | ok |
| 4.13 | **Process: stop before spawn error.** `runProcess` registers the abort listener after spawning and never removes it (Process.ts:140-143); on Windows `stopProcess` does not `taskkill` after the leader exited, so a grandchild started by the CLI can outlive the turn (documented, Process.ts:228-229). | by reading | low |
| 4.14 | **`cancelAsked` race in `consume`** looks like starvation but is not: a settled signal is processed first, and the next loop iteration sees `cancelAsked` and returns canceled (Drive.ts:522-585). Worst case one extra signal. | | ok |

## 5. Good examples to copy

| Pattern | file:line |
|---|---|
| A state enum, a terminal set, a single `whyNot(source, target)` with the whole rule in the doc comment, and a schema `superRefine` that ties `state` to `result` / `error` (the best template for the others) | tools/Call.ts:28-160 |
| Outcome as an `as const` object plus `z.enum`, with `Suspended` explicitly "not an end" | records/Outcome.ts:18-31 |
| `AiNodeOutput` constructors (`success`, `failed`, `canceled`, `suspended`) and the invariant "waits exactly when it suspends" | engine/Node.ts:83-130 |
| Result of a wait as a class union with a documented precedence (answer beats stop beats timeout) | core/src/ask/Hold.ts:20-114 |
| Control command lifecycle: `control.accepted`, then `control.applied` or `control.rejected`, settled at every end | engine/Transcript.ts:122-185 |
| State kept as records in the transcript, so a node is idempotent and resumable: `AiSummarized`, `AiSummaryFailed`, `AiApprovalExtension`, `AiToolDispatched` | default/nodes/Summarize.ts, records/Calls.ts |
| Union with `kind` const plus exhaustive `switch` with `assertNever` | sessions/src/Commands.ts:113-141, 195 |
| Foreign input default that records instead of swallowing | harnesses/src/bindings/ClaudeCode.ts:326-329 |
| Explicit precedence at a race: "a result already printed is the answer, whatever the process did after" | harness/cli/Normaliser.ts:280 |
| Graph validation up front (duplicate names, unreachable nodes, nodes that cannot reach an ending) | engine/Graph.ts:999-1100 |
| `StreamAssembler` spent state: after the first error, every `add` returns it, a partial message is never returned | core/src/generation/Streaming.ts:140-165 |
| Event delivery order by `seq` under a lock, commit before observe | events/Emitter.ts:165-213 |

## 6. Prioritised refactor list

| # | Change | Severity | Effort | Shared helper / naming | Table-driven test that pins it |
|---|---|---|---|---|---|
| 1 | Replace `AiEnding {failed, canceled}` with `kind: AiTurnOutcome`; make `Drive.finish` pass it (fixes the missing canceled message) | bug risk now | S | `AiEnding = {kind, reason}` | `Close` over (kind) x (open calls?) asserting target state and the canceled message; one case through `drive` with a canceled signal stream |
| 2 | Settle or carry a cancel in `suspended()`; check `cancellation.requested` before `Approval` and `Ask` park a call | bug risk now | S | reuse `settleCancel(step, Suspended)` (it already has an `else` for "not canceled") | scenario: cancel while an approval waits with `suspend: true`; assert `control.accepted` then `control.rejected` and a `canceled` response (or a documented carry) |
| 3 | Add `assertNever` defaults at the 5 unenforced switches and make the ladders (`Graph.end`, `Drive.finish`, `causeOfEnd`, `Response`, `Delegates.outcomeOf`) one `switch (status)` each | maintainability | S | one function `describeEnd(status, cases)` that takes an object with a key per `AiTurnOutcome` (a total map: adding an outcome is a compile error) and replaces all five ladders | table over the 5 outcomes asserting every site yields a cause, a reason and a result shape |
| 4 | One discriminated `AiTurnEnd` for graph result, harness end, node output, response | maintainability | M | `AiTurnEnd` in `records/Outcome.ts`; zod `discriminatedUnion("status", ...)` | round trip over the 5 statuses: build, parse, reject each impossible pair currently caught only by `AiAgentResponse.superRefine` |
| 5 | `AiEdgeKind` union | maintainability | M | `AiEdgeKind` `as const` plus union type | table of (edge kind x node outcome x routing mode) giving the edge `chosen` takes; today this is covered only indirectly by graph tests |
| 6 | `AiCliExit` as a union and `runProcess` always ending in exactly one terminal item; `AiProcessPhase` | bug risk (misreported spawn failure) | M | `AiCliExitKind` const | table: (spawn error, exit 0, exit 1, signal, timeout, abort, pipe held open) to the yielded exit and the `Normaliser.end` outcome |
| 7 | `AiApprovalVerdict` shared by `Approval` and `Host.approve`; move `approval_timeout`, `approver_failed`, `tool_error`, `not_approved`, `call_unidentified`, the five stream codes into `AiErrorCode` | maintainability + AGENTS.md rule | M | `denialOf(answer)` shared; the `Decision/TimedOut/Broke/Canceled` classes get a `kind` and a `switch` | table: (hold result x onDeny x suspend) to (record, events, end) run against both implementations |
| 8 | Add `Autonomous` to `AiPermissionMode`; give the model card `reasoningReplay` the enum; `onDeny` one enum used by config, request and step; `Verdict` as an `as const` object | maintainability | S each | `AiPermissionMode`, `ReasoningReplay`, `AiOnDeny`, `AiVerdict` | table over `verdictFor` (mode x rule x access x autoApprove), which is the one place that decides what a call may do and has no name-keyed test that I found |
| 9 | Terminal helpers: `aiToolCallEndedWithError(call)` for the `Denied \|\| Failed` sites; make `aiJobStateTerminal` a positive set like `ENDED` | maintainability | S | next to `aiToolCallStateTerminal` | table over every state for each helper (a new state fails the table) |
| 10 | `AiCall` single `state` field; tool batch `state`; `AiAgentRun` phase | maintainability | M | small `transition()` per class | table of (state, input) for `cancel`, `drain`, `aclose` |
| 11 | Pin the call machine itself | maintainability | S | | table of all 8 x 8 `(source, target)` pairs against `whyNot` (64 rows, expected from the doc comment). I found no test that names the rule ("cannot move", "only moves forward") |
| 12 | Signal and event ordering: a successor table for `AiHarnessSignal` and for the model and tool event kinds, checked in tests (and optionally in `drive` in dev) | maintainability | M | `LEGAL_NEXT: Record<Kind, readonly Kind[]>` | a replay test feeding recorded turns through the table; a `model.canceled` kind (or document that the pair is open-ended) |

**One helper to unify.** `assertNever` exists twice (core/src/Never.ts:5, apps/agent-harness-app/src/lib/Never.ts:5, same signature). Keep the core one, export it from `@agent-harness/core`, and have the app import it (or add the app's one-liner to the duplicate-helper guard in tests/guards/DuplicationGuard.test.ts so a third copy fails). No second helper is needed for total maps: a `Record<AiTurnOutcome, Handler>` already fails to compile when a key is missing and is shorter than a `switch`.

**Naming convention** (already used by `AiToolCallState`, `AiTurnOutcome`, `AiOutcome`, `ReasoningReplay`): `export const X = { A: "a", B: "b" } as const; export type X = (typeof X)[keyof typeof X]; export const XSchema = z.enum(X)`, one file per machine, a `whyNot`/`next` function beside it, a `terminal` helper, and every consumer a `switch` with `default: return assertNever(x, "X")`.

### Opt-in guard: measured false-positive rates

Two rules, both run over the three packages (script `/tmp/ah/rev-agent-guard.cjs`, regex based; a real guard should use the TypeScript AST like the other `tests/guards`).

| Rule | Flagged | Real lifecycle problem | False positives | Notes |
|---|---|---|---|---|
| A: an exported type or zod object with >= 3 boolean members | 10 | 1 (`AiEdge`) | **9 of 10 (90%)** | the rest are capability or option bags: `TextOutOptions` (7), `AiGraphStep`, `ConversationGraphOptions`, `AiHarnessCapabilities`, five model-capability schemas. Too noisy to enforce |
| B: >= 2 booleans whose names are lifecycle words (`done`, `failed`, `canceled`, `suspended`, `partial`, `truncated`, `retryable`, `approved`, `automatic`, `timedOut`, `blocked`, `closed`, `settled`, `continue`, ...) in one type | 4 | 4 (`AiEnding`, `AiHostDecided`, `AiApprovalDecided`, `HookVerdict`) | **0 of 4** | one is the bug in finding 2. Cheap to enforce; a ratchet starting at 4 |
| C: a type with a `status`/`outcome`/`state` member and >= 2 `\| null` or `.nullable()` members | 8 (+1 missed wrapper) | 7 | 1 of 8 (12%) (`HookEventDescriptor`, a descriptor not a lifecycle) | finds findings 1 and 2.2; start as a ratchet at 8 |
| D: `switch` over a member access with no `assertNever` default, in a void or loop function | 5 of 28 | 5 | 0, but the 4 that return a value are enforced by the compiler already | to tell them apart without type info: flag only `switch` whose enclosing function has a `void` or `Promise<void>` return |
| E: `if/else if` chain of >= 3 on one subject | 9 | 2 state-like | 7 of 9 (lexical scanning, content parts) | not worth a guard |

Suggested shape: `tests/guards/StateGuards.test.ts` using `tests/guards/Ratchet.ts` with counters `lifecycleBooleans` (rule B), `statusWithNullables` (rule C) and `switchWithoutNever` (rule D). Exceptions are listed in `ratchet-exceptions.json`, may only shrink, and a new type that matches fails. Rule A is advisory only (print, do not fail).

## 7. Honest limits

- Read in full or nearly: tools/Call.ts, records/Suspension.ts, records/Outcome.ts, engine/{Budget, Move, Route, Transition, Step, Node, Steering, ModelCall, Recovery}.ts, most of engine/Graph.ts (walk, end, suspended, injected, redirected, budget, chosen), Run.ts, default/nodes/{Approval, Close, RunTools, Generate, Alongside}.ts, harness/{Drive, Port, Signals}.ts (most), harness/Host.ts (lines 95-200, 440-640), harness/cli/{Process, Normaliser}.ts, parts of harness/cli/{Harness, Host}.ts, tools/{Permissions, Commands, Execution}.ts, Jobs.ts, records/{Cause, Calls}.ts, Response.ts, hooks/Dispatcher.ts (types only), events/{Emitter, Kinds}.ts (headers), core: Errors.ts, generation/{Call, Streaming, Result, TextToolCalls (head)}.ts, reasoning/{Adapter, Replay}.ts, ContextComposition.ts (composition loop), ask/{Answers, Hold}.ts, sessions/Commands.ts (skill expansion types).
- **Not read**: Agent.ts beyond `resume` and `runTurn`; Turn.ts beyond the head and the resume path; default/nodes/{Ask (head and branches), Decide, Classify, MemoryRecall, FactExtraction, Title, TurnSummary, ExitGuard, Afterwards (grep only), SideCall, ToolHooks (grep only)}; engine/{AssistantRouting, Conditions, Caching, Thinking, Transcript (settle functions only)}; harnesses/bindings/{Codex, Pi (parse only), ClaudeCode (parse only)}; harnesses/model-gateway/ (codecs only seen through the switch counter); hooks/{Notifications, Subscriptions, TurnHooks}; the 33 hook event files; tools/{Mcp, Local, Overrides, Memory, Builtin, FileSearch}; plugin-agent, plugin-harnesses, sessions beyond skill expansion. `registryAgentSource` is a thin factory (host/src/Host.ts:617), so it has no machine; I only read it.
- **Not run**: no test, no program, no reproduction. Findings 2, 3 and 4.4 to 4.9 are from reading and each should get a failing test before a fix. I did not execute the existing suite, so statements like "no test names the rule" come from a string search (`cannot move`, `only moves forward`, `aiToolCallMoved`) over `tests/`, and could miss a test that checks the behaviour differently.
- **Counting limits**: the scripts are regex and brace matching, not an AST (the repository's TypeScript 7 has no JS parser API to import). They count members at depth 1 of `interface`, `type X = {}` and `z.object({})` bodies, so intersections, mapped types and `z.preprocess` wrappers are missed (`AiAgentResponse` is one). `switch` default classification looks at the text after `default:`. String-literal compares include content-part discriminators, which are legitimate. The false-positive rates are for these three packages only; other packages (sessions, host, plugin-*) are other reviewers' areas.
- Dates and versions are as of main 5ff82bc; line numbers drift with any change.
