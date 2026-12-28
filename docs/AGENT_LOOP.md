# The agent loop

How one turn of an agent runs in `packages/agent`: from `agent.request()` to a response, through the model, the tools,
approvals, recovery, compaction, steering and cancel. Every claim here was read in the code named beside it. Related docs:
[COMPACTION.md](COMPACTION.md) (the summarize node in depth), [MEMORY.md](MEMORY.md), [TESTING.md](TESTING.md).

## TLDR

1. `agent.request(input)` returns an `AiAgentRun` at once; nothing runs until it is awaited or iterated. It is the turn as a value: await it, `for await` its events, `cancel()`, `inject()`, `redirect()`.
2. The turn is a walk over an `AiGraph` of nodes. The default loop is `generate -> approval -> ask -> run_tools -> generate ...` until the answer is final; `conversationGraph()` adds summarize, title and fact-extraction nodes around it.
3. The graph, not the nodes, enforces the invariants: budget before every model call, cancel gates, steering at boundaries, and a `close` node that answers every open tool call before any end.
4. Every step reports through typed events (`model.delta`, `model.generated`, `tool.result`, ...) with a per-turn `seq`; "commit" events must be accepted by the store or the run throws, "observe" events are best-effort.
5. A turn ends `completed`, `exhausted`, `failed` or `canceled` (or stops `suspended` waiting for a person); the response carries the status, a cause code and the final context.

## 1. Anatomy of a request

| Piece | Role | Code |
|---|---|---|
| `AiAgent.request()` | Draws the turn id, freezes arguments into an `AiAgentRequest`, returns the run. It sends nothing. | [Agent.ts](../packages/agent/src/Agent.ts) |
| `AiAgentRun` | Thenable and async-iterable; runs once on first await/iterate; owns `cancel`, `inject`, `redirect`, `settled`. | [Run.ts](../packages/agent/src/Run.ts) |
| `AiAgentRequest` | Frozen zod schema; types checked here, meaning checked in `start`. `stream` defaults to `true`. | [Request.ts](../packages/agent/src/Request.ts) |
| `start` / `end` (Turn) | `start` builds the first context from defaults plus request; `end` builds the response and emits `turn.ended`. Neither is a node. | [Turn.ts](../packages/agent/src/Turn.ts) |
| Harness | Runs the loop. `InternalHarness` calls `graph.run`; other harnesses (CLIs) report signals that `drive` turns into the same events. | [harness/Internal.ts](../packages/agent/src/harness/Internal.ts), [harness/Drive.ts](../packages/agent/src/harness/Drive.ts) |
| `AiGraph` | Nodes, ordered transitions, and the runner that walks them. | [engine/Graph.ts](../packages/agent/src/engine/Graph.ts) |
| `AiGraphStep` | Per-node-run frame: generator, emitter, cancellation, steering, tool runtime, approver, budgets of concurrency and repair. | [engine/Step.ts](../packages/agent/src/engine/Step.ts) |

Defaults in `aiGraphStep` (engine/Step.ts): `stream: true`, `maxConcurrentTools: 4`, `maxToolAttempts: 3`,
`approvalTimeout: 90` seconds, `onDeny: "end_turn"`, `promptCaching: true`, `cachePrefixPoints: null` (the model's default), `cacheTtl: null`. Default budget (`AI_LOOP_BUDGET_DEFAULTS` in
[records/Context.ts](../packages/agent/src/records/Context.ts)): no limit on steps, tokens, seconds, cost or side-call tokens (each is `null` until set), cached
tokens not counted.

A request that is refused before a turn exists (unknown model, tool not enabled, bad history) does not throw: it emits a single
`request.refused` and returns a `failed` response (Turn.ts header, Agent.ts `refused`). If something throws mid-run (a graph bug,
a commit sink refusing), the run rethrows after an observe-only `turn.ended` `failed` (`announceAbort`, Agent.ts).

## 2. The graph

`defaultGraph()` ([default/graphs/Default.ts](../packages/agent/src/default/graphs/Default.ts)):

```mermaid
flowchart LR
  G["generate"] -- "tool calls" --> A["approval"]
  G -- "final answer" --> DONE(("END completed"))
  G -- "more to do" --> G
  A --> K["ask"]
  K --> R["run_tools"]
  R -- "next pass" --> G
```

When the turn has hooks, a final answer goes through the `exit_guard` node first (`generate -> exit_guard -> end`): the `stop` gate (`subagent_stop` in a subagent's child session) may keep the turn going, and the loop runs another step with the hook's reason said to the model. A turn with no hooks routes straight to the end ([HOOKS.md](HOOKS.md)).

Transitions are an ordered list per node; the first whose condition passes is taken, the last has none. "More to do" covers a
generation that is not final: `max_tokens` with no tool calls, no text, or `context_window` (`isFinal` in
[default/Rules.ts](../packages/agent/src/default/Rules.ts)). `refusal` counts as final; `content_filter` never gets to routing,
`generate` fails it.

`conversationGraph()` ([default/graphs/Conversation.ts](../packages/agent/src/default/graphs/Conversation.ts)) is the default
loop plus edits applied in order:

- `Summarize` is placed before `generate` on arrivals from other nodes (not on the `generate -> generate` edge).
- `Afterwards` replaces the "final answer" exit when in-turn facts or turn summaries are on: it runs `FactExtraction` / `TurnSummary` after the answer is on the record, then `END.completed`. In the `chat` and `operation` session graphs, `memory.extract` and `summaries.turn` are in the graph only with `options.timing: in_turn`; with `after_turn` (the default) the host runs them together in parallel after the turn is saved as `final_answer`, apart from the turn (docs/MEMORY.md, "When the extraction runs").
- Optional `triage` classifier first; in standalone `conversationGraph()` `FirstTitle` and `Alongside([Title])` are prepended last so they run first (`Alongside` joins before the turn ends or suspends). In the managed `chat` session graph, only `FirstTitle` stays in the graph (for the instant 0 ms first-sentence stand-in) while the model `title.generate` call runs apart in parallel with turn generation (`SessionTitleJob`), holding no database unit and never delaying turn completion.
- `CatalogCheck` (the `chat` session graph prepends it unless `operations.catalogue.enabled` is false) runs once per turn before the first `generate`: one side call (`op_catalogue_select`, the `catalogue.select` operation settings) over the tools and on-demand skills that are not loaded. Tools it picks join the loaded set through `selectTools` (the checks of `load_tools`; a stored `tools_loaded` record keeps them); skills it picks are only shown, as a stored note "Skills that may fit this request" (`name: description` lines, never a body, not stored again when the picks equal the last turn's, injected after the turn's first message by `withSkillsNote`). It makes no call when nothing is unloaded, the mode is `off`, or the turn already has its `catalog_selected` record (a turn resumed after an approval does not check twice), and its usage is counted in the turn's spend and in `usageByCaller` like any operation's. A skills note whose anchor message a summary hid is stored again. A failed call is `operation.failed` that does not end the turn. Names outside the catalog are dropped. With the option `skip_when_at_most` N above 0 and between 1 and N entries unloaded, it makes no call: every entry is loaded or shown, and `catalog_selected` carries `skipped: "few_entries"` (the default 0 always picks); a pick that ran records its duration in `durationMs`. A skill whose `hidden_when_tools_loaded` tools are all loaded is left out of the entries and of the skills note (`config/skills/README.md`). When memory recall is on too, the `chat` session graph runs `CatalogCheck` and `MemoryRecall` in one `Alongside` node (`before_the_model`, `join: true`): both run at the same time, the node waits for both, and their records land in the order they had when run one after the other (catalogue check first). Code: `default/nodes/CatalogCheck.ts`, `default/nodes/Alongside.ts`, `sessions/graphs/Compaction.ts` (`beforeTheModel`), `core/src/operations/Catalog.ts`, `records/Catalog.ts`.
- **File and search tools up front (step 0).** In a progressive turn the set loaded before the first `generate` is `bash`, the file tools (`FILE_TOOLS` in `packages/protocol/src/BuiltinTools.ts`, re-exported by `tools/BuiltinNames.ts` and used by `Turn.ts`), the skills tool, `list_mcps` and `load_tools`, so the model spends no step on `load_tools` before it reads or searches a file.
- `grep` and `glob` drop the foreign argument names of other search tools (`SEARCH_FOREIGN_INPUT`, `tools/FileSearch.ts`) and start the result with one line `ignored input: <names> (<reason>)`; any other unknown name is still `invalid_input` (docs/PLUGINS.md).
- An operation that fails is `operation.failed` and never changes the answer. `settle: "later"` ends the run at the answer; `await run.settled()` gives the response with the side calls' records.

**The executor chain of a side call.** `runOperation` ([operations/RunOperation.ts](../packages/agent/src/operations/RunOperation.ts)) walks an operation's chain in order. An entry hands over to the next when it errors, times out, answers an unknown label or a confidence outside 0 to 1, answers below its `min_confidence`, or (a decision endpoint, that is anything but `chat`) answers with no confidence at all; an entry whose `calibration` has expired is not called (`stale_calibration`). A chain that decides nothing fails the run, or, for the permission check, escalates it to a person. A `shadow` entry runs beside the live chain, detached, under `min(entry timeout, 5 s)`: its attempt is recorded after the live ones (a shadow still running when the live chain ends is recorded as a timeout), it never decides, it can neither throw into nor delay the live path, and its tokens are not counted against the side-call allowance. That allowance (`maxOperationTokens`, the operation's `budget.max_tokens`) stops the `chat` leg only: a decision model or a reranker runs with it spent. Each attempt keeps the entry's calibration id and the redacted `features` the executor returned (kept for `operationRetention` days, none at 0); a decision attempt's features say `via` (`native`, `structured` or `plain`) and, when a chat model emulated the decision, `parse` (`json`, `fence`, `embedded` or `retry`) and `emulated_by` (its address). The executors are `decisionExecutor` (`decision`: `decisions.decide`, `decisions.classify`, `permission.check` as noul or choice questions, `memory.resolve` as one choice question per kept fact; [operations/Decision.ts](../packages/agent/src/operations/Decision.ts)) and `rerankExecutor` (`rerank`: `catalogue.select` and `memory.recall`; [operations/Rerank.ts](../packages/agent/src/operations/Rerank.ts)). A reranker picks what scores at or above `high`, drops what is at or below `low`, and reports a confidence under its floor when a candidate is in the band between: the chain then hands the LLM leg only that band as its candidates, and the two sets of picks are merged. `extractionExecutor` (`extractions`: `title.generate` as a text field, `memory.extract` as a list field; [operations/Extractions.ts](../packages/agent/src/operations/Extractions.ts)) returns the chat runner's own value, or an `invalid_output` error when its answer is incomplete. `decisionExecutors` adds them to a run when the client can `decide`, `rerank` and `extract`; the rerank picks of `catalogue.select` are capped by `max_picks` (default 5) and `thresholdForPrecision(samples, target)` ([core/src/operations/Precision.ts](../packages/core/src/operations/Precision.ts)) chooses a `high` for a precision target from labelled samples; the default chain is still the single `chat` entry, so nothing changes until a configuration names another endpoint.

**Edges are a union.** A graph is written with `to(target, { when, offer, rule })`; `build` turns each transition into one `AiEdge`, a union on `kind` ([engine/Graph.ts](../packages/agent/src/engine/Graph.ts), `AiEdgeKind`): `rule`, `default` (the last transition), `offer` (an assistant may pick it; never taken under `rules`), `offer_rule` (an offer that is also a rule), `assist` (the engine's edge into `assistant_routing`), `assist_exit` (an exit of `assistant_routing`, with its `source`) and `outcome` (the engine's `failed`/`canceled` edges). Each carries only its own fields (`offer`, `source`, `outcome`), and `chosen` and `describe()` are one `switch` over the kind that ends in `assertNever`. `Choice.by` is `AiChoiceBy` (`assistant | default | rule`, written to `graph.routed`).

The constructor of `AiGraph` refuses a graph with unreachable nodes, a node with no transitions, or a last transition that has a
condition. The kit's own cancel route is put first among the any-node routes and cannot be removed.

## 3. One turn as a state machine

`Gate`, `ModelCall` and `Recovery` all belong to the `generate` node plus the engine's pre-node gate; `Summarize`, `Approval`, `Ask`, `RunTools` and `Close` are nodes of those names. `Start` and `Redirected` are engine steps, not nodes.

```mermaid
stateDiagram-v2
  [*] --> Start : request.received, turn.started
  Start --> Summarize : conversation graph only
  Start --> Gate : default graph
  Summarize --> Gate : no-op below threshold
  Gate --> ModelCall : budget ok, step counted
  Gate --> Close : budget spent, exhausted
  Gate --> Close : cancel requested, canceled
  ModelCall --> Recovery : output_truncated or context_window_exceeded
  Recovery --> ModelCall : one retry, model.retrying
  Recovery --> Close : no way forward, failed
  ModelCall --> Close : model failed, failed
  ModelCall --> Approval : tool calls
  ModelCall --> Gate : more to do, or steered by an inject
  ModelCall --> Close : final answer, completed
  Approval --> Ask : allowed, approved, or timed out (rejected)
  Approval --> Close : denied with end_turn, canceled
  Approval --> Close : approver error, failed
  Ask --> RunTools
  RunTools --> Summarize : next pass, conversation graph
  RunTools --> Gate : next pass, default graph
  RunTools --> Close : cancel during results, canceled
  Gate --> Redirected : redirect at boundary
  ModelCall --> Redirected : redirect at boundary
  RunTools --> Redirected : redirect at boundary
  Redirected --> Gate : open calls closed with why, back to entry
  Approval --> Suspended : nobody to answer, wait.suspend on
  Ask --> Suspended : nobody to answer, wait.suspend on
  Suspended --> Approval : AiAgent.resume
  Close --> [*] : turn.ended
```

Notes on the diagram, each from the code:

- **Gate** is the top of the graph's loop (`walk` in engine/Graph.ts). For a node that `spends` (a model call) it checks cancel first, then says injected messages, then judges the budget (`graph.budget_checked`), then counts the step. Only after that does the node run.
- **ModelCall** is `callModel` in [engine/ModelCall.ts](../packages/agent/src/engine/ModelCall.ts); **Recovery** is [engine/Recovery.ts](../packages/agent/src/engine/Recovery.ts) (section 7).
- **Redirected** is not a node: `AiGraph.redirected` runs the closer with reason `redirected: ...` so open calls are answered, appends the redirect message, and re-enters at the graph's entry by the edge `redirect`.
- **Suspended** is an outcome, not an end: no closer runs, open calls stay open (unless a cancel was accepted while the node parked its calls: `walk` checks the cancel before it returns `suspended`, and the turn ends `canceled` through `end`, the closer answering the parked calls), `turn.suspended` is emitted, and `AiAgent.resume(...)` re-enters the node named in the suspension.
- **Close** is not a route. Every end (`AiGraph.end`) joins side calls, runs the closer, settles the cancel and rejects unapplied steers. The closer reads one `AiEnding { reason, kind }`, with `kind` an `AiEndingKind` (`closed | failed | canceled`, from the outcome by `aiEndingKindOf`): a `canceled` ending, from the graph or from `drive` (Pi, Claude Code, Codex), leaves the assistant message `Request canceled`.
- A cancel is also checked after each node by the any-node cancel route, but only when the node is `interruptible`. `RunTools` is not (it races the cancel itself).

### How a turn ends: `AiTurnEnd`

One discriminated union on `status` ([records/TurnEnd.ts](../packages/agent/src/records/TurnEnd.ts)) says how a turn ended and carries exactly the fields the status allows (the others are the literal `null`): `completed` (nothing else), `suspended` (`suspension`, `reason`), `failed` (`error`, `cause`), `canceled` (`reason`, `cause`), `exhausted` (`exhaustedBy`, `reason`, `cause`). The members are flat with the same names the records always had, so the JSON of a response or a stored record is unchanged. `AiGraphResult` is `AiTurnEnd` plus `context` and `edge`; `AiAgentResponse` is its fields plus `AiAgentResponseEnd` (the `answer` only on `completed`); a harness's `harness_end` signal is built by `aiHarnessEnd(status, fields)`, one overload per status, and its schema refuses the combinations a status does not allow (a harness cannot end `suspended`); a node's output is `AiNodeOutput`, a union on `outcome` (`success`, `failed`, `canceled`, `suspended`) whose constructors are the only way to make one (a suspended node waits on at least one ask). `aiTurnEndOf(status, parts)` is the one switch from a status to its member, and `aiTurnOutcomeHasNoCause` the one list of the statuses without a cause (`completed`, `suspended`). A response parsed from JSON is still checked by its schema's `superRefine`.

## 4. Model stream to events to tools

Streaming is the default: `request.stream` is `true`, `AiGraphStep.stream` is `true`. In `makeCall` (ModelCall.ts), when
`step.stream` is true the loop calls `generator.stream(request)`, registers the pending call with `step.cancellation`, and
drains it; otherwise it calls `generator.generate(request)`. Events flow either way, but `model.delta` only exists for a stream.

**Files in the request.** A message holds an attachment as a reference (`stored_file`: a file id and its hash). A host that keeps files hands the agent a resolver (`agent.resolveFilesWith`, a session turn does) and the agent's generator is then wrapped in `AiFileResolvingGenerator` (`core/src/FileResolver.ts`): it replaces each reference by bytes or a labelled text part, or ends the call with `file_not_found` or `file_unsupported`, just before the model is called. The loop's context, its records and `model.requested` keep the reference, so a replay is byte-stable; the bytes are only in the outgoing request. A tool that is about the session the turn runs in (`attachment_list`, `attachment_read`) learns it from `AiToolInvocation.conversationId`, which the batch takes from the context. See [FILES.md](FILES.md).

```mermaid
sequenceDiagram
  participant Gen as generate node
  participant MC as callModel
  participant Prov as generator (AiClient or fake)
  participant Bus as AiEmitter
  participant Sinks as commit sink + observers
  participant Graph as AiGraph
  participant RT as run_tools node
  participant Tools as IAiToolRuntime

  Gen->>MC: request input, pass, purpose turn
  MC->>Prov: stream(request)
  Prov-->>MC: started notice (provider, wireId, messageId)
  MC->>Bus: model.requested
  loop each stream event
    Prov-->>MC: text or reasoning or tool-call delta
    MC->>Bus: model.delta (messageId, delta)
  end
  Prov-->>MC: terminal AiTurn (or AiCallError)
  MC->>Bus: model.generated (or model.failed)
  MC-->>Gen: generation
  Gen-->>Graph: success: message + AiGenerated record
  Graph->>Bus: message.appended, tool.calls_requested
  Graph->>Bus: graph.routed, then approval and ask nodes
  Graph->>RT: run_tools
  RT->>Bus: tool.started per dispatched call
  RT->>Tools: invoke (at most 4 at once)
  Tools-->>RT: completed or failed outcome
  RT->>Bus: tool.result per call
  RT-->>Graph: one tool message, calls in call order
  Bus->>Sinks: commit events first, awaited, then observers
```

Details from `drain`:

- Bindings assemble a stream with `StreamAssembler` (core/src/generation/Streaming.ts), a phase machine: `open` (blocks arrive), `stopped` (`message_stop` came: only usage follows), `finished` (the usage frame came), `failed` (the first error spends it). A delta out of that order is one `stream_out_of_order` failure, written in one place. A frame a binding does not know (Bedrock events and delta types it has no case for) is an `unrecognised` delta: it adds nothing to the message and is listed in `assembler.unrecognised`. `streamWithRetry` (core/src/bindings/Retry.ts) tracks each attempt as `opening`, `streaming` or `failed`, and `attempts` below 1 is an error event, not a silent stream.
- Every stream event that is not the terminal value becomes `model.delta`. The terminal value is an `AiTurn` or an `AiCallError`; a stream that ends without one is a non-retryable transport error `stream_incomplete`.
- Cache points (`engine/Caching.ts`): `generation.promptCaching` (default on) puts one at the end of the last user-turn message. `generation.cachePrefixPoints` (unset: on for an Anthropic Claude model, off for every other; `true` or `false` decides) adds one after the system block (`systemCachePoint` on the context) and one after the tool list (`toolsCachePoint`), never beyond `capabilities.input.cachePointsMax` (the message-end point counts; no known maximum means none added). `generation.cacheTtl: "1h"` makes them ask for the 1-hour lifetime, only where `capabilities.input.cacheTtl1h` is true; unset or `"5m"` sends no `ttl`. A prefix certainly below `capabilities.input.cacheMinTokens` (twice its rough estimate still under it; a file makes the size unknown) gets no point there. Bedrock limits are in [MODELS.md](MODELS.md).
- With `thinkingTags` on, text deltas go through a `ThinkingSplitter` and are re-emitted as `text` or `reasoning` deltas; the transcript keeps the text as written.
- `model.requested` comes from `AiCall.onStarted` when the generator is an `AiCall` (it then carries provider, wire id and the answer's message id). A generator that is not an `AiCall` gets `model.requested` emitted by the loop before the call, without those fields, and can only be stopped at the next gate. It also carries `composition`: the request's parts by kind and name with a rough token count each (`roughContextComponents` in `core/src/ContextComposition.ts`: the system prompt, each skill and the instructions by name, the memory recall, each tool definition, the messages, each tool's calls and results, files), computed by `callModel` (and `drive`) so the session journal can store it with the call's usage.
- The emitter assigns `agentId`, `turnId`, `seq`, `at`. A commit event goes to the commit sink first and a refusal throws `AiCommitError` out of the run; an observer that throws is logged and skipped ([events/Emitter.ts](../packages/agent/src/events/Emitter.ts)).
- Subscribing: `run.onEvent`, `run.on(kind)` or named handlers, attached before the run starts ([events/Subscriptions.ts](../packages/agent/src/events/Subscriptions.ts), Run.ts `add`). An iterated run also gets every event in `seq` order, then the response last.

## 5. Event kinds

The catalogue is closed (`AiAgentEventKind`, [events/Kinds.ts](../packages/agent/src/events/Kinds.ts)); class is from `EVENT_CLASS`
(C = commit, O = observe). "Emitted by" is from `emitEvent`/`emit.emit` call sites.

| Kind | Class | Emitted by |
|---|---|---|
| `request.received`, `turn.started` | C | `start` in Turn.ts, once the request resolved |
| `request.refused` | O | Agent.ts `emitRefused`; the only event of a refused request |
| `turn.ended` | O | `end` in Turn.ts (not when suspended); `announceAbort` for a turn that throws |
| `turn.suspended` | C | `AiGraph.suspended` |
| `turn.resumed` | C | `start` in Turn.ts when resuming |
| `context.building` | O | `generate` node, each pass |
| `context.built` | C | `generate` node: message count, tool names, `unavailable` tools |
| `model.requested` | C | `callModel` (also `drive` for CLI harnesses) |
| `model.delta` | O | `drain` in ModelCall.ts, one per stream event (also `drive`) |
| `model.generated` | C | `callModel` on success (also `drive`) |
| `model.retrying` | O | `callModel` via `AiCall.onRetry` (binding retry); `Recovery.announce` with `reason` and what changed |
| `model.failed` | O | `callModel` (unless the caller will retry); `Recovery.failed`; `drive` |
| `skill.tools_checked` | O | the first pass of `generate` (`default/nodes/Generate.ts`): the tools the turn's loaded skills name in `allowed-tools`; `loaded` lists those taken from the lazy catalog, `unavailable` lists `{ name, why }` (`denied`, `disabled`, `missing`, `deferred_refused`). Not emitted when both are empty |
| `model.cache_miss_suspected` | O | `announceCacheMiss` (engine/CacheMiss.ts) in `generate`: a cache point was sent, an earlier call exists, `cacheReadTokens` is 0 |
| `message.appended` | C | `appendMessages` (engine/Transcript.ts) for every node message; `start` for the user message |
| `tool.calls_requested` | C | `appendMessages`, the moment an assistant message asks for tools |
| `tool.approval_requested/accepted/denied` | C | `approval` node (also `drive`) |
| `ask.requested/answered/declined/expired` | C | `ask` node (also `drive`) |
| `permission.requested/approved/denied` | C | Only found in `harness/Drive.ts` (CLI harnesses); not emitted by the default graph nodes I read |
| `tool.started` | C | `run_tools` via `AiToolBatch` `onStart` (also `drive`) |
| `tool.repair_requested`, `tool.repaired` | C | `run_tools` repair logic |
| `tool.result` | C | `run_tools`, `approval` (denied), `ask`, `close`, `drive` |
| `tool.redacted`, `tool.mock_applied` | O | `announce` in engine/ToolNotes.ts, after a result |
| `graph.entered`, `graph.exited` | O | `AiNode.invoke`, around every node |
| `graph.routed` | O | `AiGraph.routed`, the transition taken |
| `graph.budget_checked` | O | `AiGraph.budget`, before each model-call node |
| `operation.started` | O | `runOperation` when the definition has `announceStart` (the `summarize` node does), just before the first live attempt: `node`, `runId`, `operation`, `trigger`. Not recorded in the journal; the app shows a running row until `operation.completed/failed/skipped` or the `compacted` separator |
| `operation.completed/failed/skipped` | O | one event per run of an operation, carrying the run and its attempts (`runOperation` in `operations/`; the aspect nodes in `default/nodes/` and `ByHand.ts` call it) |
| `control.accepted/applied` | C | engine/Transcript.ts and Graph.ts: a gate first sees a cancel or steer; applied when the transcript has the message |
| `control.rejected` | O | Transcript.ts: a repeat cancel, or a steer the turn ended before applying |
| `job.started`, `job.settled` | O | [Jobs.ts](../packages/agent/src/Jobs.ts) |
| `hook.started`, `hook.completed`, `hook.failed` | O | the hook dispatcher, once per hook invocation of the turn ([HOOKS.md](HOOKS.md)); recorded through the turn's emitter |

## 6. Tools, approvals, assignments

**Tool runtime.** The loop holds one port, `IAiToolRuntime { tools(enabled), invoke(call) }`
([tools/Contract.ts](../packages/agent/src/tools/Contract.ts)), plus optional `open()`/`aclose()` for the run's lifetime. `start`
lists the runtime once (`resolveTools`, [tools/Toolset.ts](../packages/agent/src/tools/Toolset.ts)): enabled tools the runtime does
not serve are left out and named `unserved`; tools needing approval are withheld when no approver exists. What the model can
call is exactly the served names, and every `invoke` re-checks the list and the input schema. The runtime never retries; the loop
does. Many runtimes compose behind one router ([tools/Router.ts](../packages/agent/src/tools/Router.ts)).

**`approval` node** ([default/nodes/Approval.ts](../packages/agent/src/default/nodes/Approval.ts)). Permissions decide first
(deny rule refuses and the model is told; allow rule, autonomous run, `bypass_permissions` or `autoApprove` run it, recorded
`automatic`; under `auto` a `permission.check` call (prompt `op_decide`) judges; a `read` no rule names runs). What is left is asked of `step.approver` one call
at a time, for the exact input, with `tool.approval_requested`, then `accepted` (call becomes `replied`) or `denied`.

- Denied with `onDeny` unset (`end_turn`): the turn stops, the node returns `canceled`, `tool.approval_denied` and `tool.result` are emitted and the closer answers the open calls.
- `onDeny: tell_model`: the call is answered with the denial and the loop goes on.
- No answer within `approvalTimeout` is `approval_timeout`, an approver that throws is `approver_failed`; both end the turn `failed`. What `hold` returned becomes one `AiApprovalVerdict` (`approved`, `declined`, `timed_out`, `approver_failed`, `canceled`; [tools/ApprovalVerdict.ts](../packages/agent/src/tools/ApprovalVerdict.ts)) with one `approvalDenialOf`, used by this node and by the CLI harness's host (`harness/Host.approve`) alike. The codes live in `AiErrorCode`.
- Permission modes are `manual`, `auto`, `bypass_permissions` and `autonomous` (never asks, ignores ask rules, deny rules still hold). The settings key `autonomous: true` is still accepted and means `mode: "autonomous"`; code reads `aiPermissionSettingsEffectiveMode`.
- Full access skips routine tool approvals, including ordinary Git commands. The credential guard still checks files and directories named as operands. Search patterns such as `find . -not -path '*/.git/*'` are filters and do not trigger that guard. This also applies before a find action such as `-exec wc -c {} +`. The action and its arguments still go through the command and credential checks.
- **A shell tool is classified before anything is asked.** Command rules (`permissions.denyCommands`) refuse a call of a shell tool (`bash`, `shell`, an MCP server's `*___bash`) in every mode, before the verdict. A call the tool's registry entry says needs no asking (`IToolEntry.unasked`: for `bash` a read-only command, a `workdir` in a `full` folder, or, when the run's `allow` holds `bash:inside_folder` (the retired "Accept edits" mode of the app; the engine still honours the rule), a command whose every write is statically inside the session folder, `writesInsideFolder` in `packages/agent/src/tools/ShellWrites.ts`; a variable path, a subshell, `cd`, a network or install command, a `..` out of the folder, the folder itself or a secret path all still ask) runs unasked, unless the person's own ask rule names the tool. A command `classifyCommand` reads as plainly risky is never put to the permission check, so no model is called: a person is asked. Secret-path analysis treats a grep pattern as data and checks grep file operands (including `-f` pattern files) as paths, so mentioning `/.git/` in a filter does not ask while reading `.git/config` still does. The rest is the usual path (asked in `manual`, checked in `auto`; `HIGH_RISK_TOOLS` still keeps the decision model out of a command that names a place of secrets); docs/PLUGINS.md, "The built-in tools and the working folder".
- **A decision model on the permission check is allow-only and guarded.** The default chain of `permission.check` is the single `chat` entry; a `decision` entry may be added in front of it, and it can only contribute an allow: a yes at or above `ALLOW_CONFIDENCE` (0.97) and the entry's `min_confidence`. A no, an abstention, a refusal, an error, a timeout, a low, missing or out-of-range confidence, an unknown label and a `shadow` yes are never a deny and never an allow: the chain goes on, and when none decides the run is `escalated` to a person, exactly as with the chat leg alone. The decision model is not consulted (`checkedBy` cuts the chain to its `chat` entries before the run) when a command rule or a standing approval already covers the call, or when the call is high-risk (`isHighRisk`, [tools/Permissions.ts](../packages/agent/src/tools/Permissions.ts): `HIGH_RISK_TOOLS` names the shell tools, the network and destructive programs and the files that hold secrets; a shell tool whose command cannot be read, and a write outside the working folder, are high-risk too). Deny rules, hooks, ask rules and `full_folder` are decided before the check is reached. The side-call allowance stops the `chat` leg only.
- With `wait.suspend` on and nobody to answer, the node returns `suspended` instead.

**`ask` node** asks the model's `ask_user_question` calls. Declined is an answer; a `path` question (a folder or a file, docs/FILES.md) is declined by leaving it empty, and the model reads `declined: true`. An unanswered question (`ask.expired`) records `AiAskExpiredExtension` and completes that call with `expiredQuestionResult` (`outcome: "expired"`, telling the model nobody answered within the time limit and to proceed with its own sensible recommendation, without guessing a filesystem path on `path` questions), so the run goes on. An approver that throws or a mismatched answer fails the turn (`ask_failed`).

**`run_tools` node** ([default/nodes/RunTools.ts](../packages/agent/src/default/nodes/RunTools.ts)).

- Dispatches runnable calls through `AiToolBatch` ([tools/Execution.ts](../packages/agent/src/tools/Execution.ts)), at most `maxConcurrentTools` at once; outcomes are consumed as they finish, then written as one `tool` message in call order.
- A call whose tool needs approval and was not approved is never sent, whatever graph led here: it fails `denied` (`not_approved`). A graph with no `ask` node fails `ask_user_question` closed (`not_asked`).
- A runtime that throws, or is missing, becomes a failed result for the model, never an exception for the loop (`invokeSafely`). A `deferred` outcome fails as `deferral_unavailable` in this node.
- A retryable `input` error with attempts left (`maxToolAttempts`, 3) generates a `user` message asking the model for corrected arguments. `tool.repair_requested` records the request, and `tool.repaired` records success so `toContext()` can hide the failed attempt. A non-retryable error stays in the tool result. The app also hides older repair bubbles linked to non-retryable failures and keeps their tool results visible.
- A cancel while results arrive stops the rest; what arrived is appended and `close` answers the others.

**Assignments** ([Delegates.ts](../packages/agent/src/Delegates.ts)). `new AiAgent(..., { delegates: [{ name, description, agent }] })` mounts an `AiDelegateRuntime` (namespace `agents`) as the agent's own tools, so each subagent is just a tool `name(task)` to the loop.

- A subagent knows only its task. Its final answer is the tool result.
- It inherits the effective parent permission grant, capped by explicit child restrictions. A Full access child writes within its authorized folders without asking; explicit ask/deny rules and safety guards remain in force. Required approvals ask the lead's person through the lead's approver. A refusal fails the lead's call as `denied`.
- Own budget: `maxSteps` and `maxSeconds`, both unset unless given (callers may also pass an optional `timeout_seconds` per assignment call or `agent_start` entry). Steps spent: the call fails (`subagent_exhausted`) and the lead goes on. `maxSeconds` does not hard-stop a sub-agent: it steers the sub-agent to summarize its work and disables tool calls for that session; see [the sub-agent time limit](JOBS_AND_SUBAGENT_SESSIONS.md#sub-agent-time-limit). Its tokens and cost are not added to the lead's budget (reported to `onFinish`).
- The lead's cancel aborts the call's signal and cancels the subagent. Depth is fixed at build time (`MAX_DELEGATION_DEPTH = 3`).
- Assignment events are not in the lead's stream; `onEvent` receives them with the call they belong to. A `background` assignment becomes a job (`IAiJobHost`); `delegateRunner` can run it in a child session.

## 7. Recovery, compaction, steering, cancel

**Model-call recovery** (`generate` plus engine/Recovery.ts, controlled by `generation.recovery`):

- `output_truncated` (a tool call cut off by `maxOutputTokens`): under `escalate`, one retry with the cap raised to the ceiling (or one reasoning effort lower if already there). If the retry fails, or under `tell_model`, the cut-off call is answered with an error the model reads and the loop goes on. Cut off again on the pass right after being told: the turn fails `output_truncated`.
- `context_window_exceeded` / `context_overflow`: under `shrink`, one retry with the largest tool results cut to a head and tail, in what is sent only. Deterministic truncation, never a summarising call. A retry that still fails fails the turn.
- A model that always thinks (reasoning cannot be turned off) is not sent Anthropic-signed reasoning blocks at all: the history carries message contents only (`withoutSignedReasoning`, before each call). Blocks of another origin (a Gemini thought signature) stay, and so do all blocks for a model that can stop thinking. The retry below stays as a safety net.
- A request the provider refuses itself (HTTP 400, not retryable) while its history replays reasoning blocks: one retry without those blocks (`model.retrying`, `reason: "reasoning_replay_refused"`). A model that can think with reasoning off is also asked not to think (`reasoning: "off"`, as a model that thinks on a budget wants its blocks back); a model that always thinks keeps its reasoning setting (`reasoning` on the event is that setting), because a history with no blocks is valid for it. A provider signs each block against the request that produced it: the same system text, the same tool set (its order does not matter) and the same earlier messages. When `load_tools` or a skill changes the tool set in the middle of a turn, every block of the history goes stale at once and the next call is refused; a stored block that is damaged on its own (its signature is short next to its text) is refused alone. Once the retry succeeds, the rest of that turn leaves the blocks out from the first call. A history with no reasoning is not retried: the turn fails as before, with the outline of the request.
- `model.failed` and the `model.retrying` of that recovery carry `shape`, the outline of the refused request: messages by role, blocks by kind, sizes, each reasoning block (visible characters and signature characters), cache points and the settings. Never content ([records/RequestShape.ts](../packages/agent/src/records/RequestShape.ts)).
- Each retry is announced `model.retrying` and is a model call counted in the step's usage; a failed call reports no usage, so none is counted. A partial message of a failed call is never appended.
- A text answer cut off by `max_tokens` is not final, so another pass, bounded by the step budget.

**Compaction** (`Compact`, [default/nodes/Compact.ts](../packages/agent/src/default/nodes/Compact.ts), which wraps `Summarize`, [default/nodes/Summarize.ts](../packages/agent/src/default/nodes/Summarize.ts); full rules in [COMPACTION.md](COMPACTION.md)). Before a model call it does nothing until the conversation passes `over` tokens or `overRatio` (0.7) of the model's window; then it appends a summary `user` message and an `AiSummarized` record, and `toContext()` shows the summary in place of the covered messages. The transcript stays whole. The cut is on a safe boundary, so a call is never separated from its result. A failed summary never ends the turn and is not retried in the same turn. Its thresholds come from `compaction.context` (`over_ratio`, `keep_recent_turns`, `keep_recent_batches`, `summarize_over_tokens`; see [CONFIGURATION.md](CONFIGURATION.md)). It is a run of `summaries.session` (`runOperation`): one `operation.*` event carries the run, whose result is the summary (its text, what it covers, what it kept). The history a turn starts from replays each earlier turn's stored recall record as the same injected `user` message before that turn's first message, so the request of turn N+1 starts with the bytes of turn N's.

**Steering** ([engine/Steering.ts](../packages/agent/src/engine/Steering.ts), `AiAgentRun.inject/redirect`). Both are requests applied at boundaries, never mid-call.

- `inject(message)`: when a person's message arrives during a tool batch (`interrupt: true`, the default for a user caller) and a job host (`step.jobs`) is available, every call already running is moved into a background job (`jobMovedToBackgroundText`, `-> succeeded`) instead of being killed, and any unstarted call waiting for a concurrency slot is answered with the error "interrupted: the person sent a new message ..." (`-> canceled`, with an `AiToolClosed` record); without a job host, running calls are stopped and answered as interrupted as well. Non-interrupting injects (`interrupt: false`, such as a background job result or a sub-agent message/question) wait for the running tool batch to finish before being appended before the next model call. Calls that already finished keep their results. A cancel always wins over an interrupt (`engine/Steering.ts` `waitInject`, `default/nodes/RunTools.ts`). If the model answers while an inject waits, the answer is not final: the same node is entered again by edge `steered`.
- `redirect(message, reason)`: after the running node, open calls are answered with an error saying why, the message is appended and the graph goes back to its entry (edge `redirect`). Dispatched work is not recalled.
- Both return `false` once the run has ended. `control.accepted` when a gate first sees it, `control.applied` when in the transcript, `control.rejected` if the turn ended first.

**Cancel** (`AiCancellation`, engine/Step.ts). `run.cancel(reason)` returns `false` if already asked or ended; a repeat is announced `control.rejected`.

- A model call in flight is stopped (the pending `AiCall` is cancelled); the call returns a `canceled` error, its partial is discarded, nothing enters the transcript, its tokens are not counted, and no `model.failed` is emitted.
- Nothing billable starts for a canceled turn: the gate checks cancel before the budget.
- Every ending runs `close`: each open `tool_use` gets an error result carrying the reason, and a canceled turn ends with an assistant message `Request canceled` (`CANCELED_TEXT`). Side calls (title, facts) are stopped through the same cancellation.
- `run.cancel()` on a turn that ended with side calls still running (`settle: "later"`) stops them too.

## 8. Failure rules

**What stops a turn.** Only these, each proven by a test (`tests/agent/DefaultApproval.test.ts`, `DriveEnding.test.ts`, `EngineSteering.test.ts`):

- a cancel (`run.cancel`): the turn ends `canceled` and `close` answers every open call;
- the end of the model's answer with no tool call: the turn ends `completed`;
- a budget or turn limit (steps, tokens, cost, seconds): the turn ends `exhausted`;
- a person's no under `onDeny: "end_turn"` (the default): the turn ends `canceled` (`approval_declined`); under `tell_model` it is information instead;
- an approver that fails or does not answer in time: the turn ends `failed`, whatever `onDeny` says;
- a model error the recovery rules cannot repair: the turn ends `failed`.

Everything else is information for the model and the loop goes on: a failing command (its exit code and output are the result), a timeout (text with the limit, no exit code), a refused or thrown tool (any `AiToolErrorKind`, as `<kind> error (<code>): <message>`), a rejected `file_write` op `edit` (its code and a hint), a deny rule, a tool never enabled, and a steering message (said as a `user` message before the next model call; a person's steer moves running tools into background jobs and interrupts unstarted ones first).

| Situation | What happens | Where |
|---|---|---|
| Request invalid or names unknown model/tool | `request.refused`, `failed` response, no turn | Turn.ts, Agent.ts |
| Steps, tokens, cost or seconds spent | Checked before each model call; ends `exhausted` (`budget_steps/tokens/cost/seconds`) | engine/Budget.ts, Graph.ts |
| Time a person was asked | Excluded from `maxSeconds` (`heldMs`) | Graph.ts `node.holds` |
| Model error (not recoverable) | `model.failed`; turn `failed` with the error | Generate.ts |
| `content_filter` stop | Turn `failed`; usage still recorded | Generate.ts |
| Stream with no terminal value | `stream_incomplete`, transport error, not retryable | ModelCall.ts |
| Rule/condition throws or times out | Turn `failed`, `routing_failed` | Graph.ts |
| Tool fails | Error result for the model, loop continues. Retryable `input` errors can get a repair request | RunTools.ts |
| Tool runtime throws / missing | Failed result (`runtime_raised`, `no_runtime`), never an exception. A database lease timeout is a retryable `timeout` error (`database_busy`: "the database was busy: try this tool call again"); the turn goes on | tools/Execution.ts |
| Denied by a person | Default: turn ends `canceled` (`approval_declined`); `tell_model`: loop goes on | Approval.ts |
| Approval timeout / approver throws | Turn `failed` | Approval.ts |
| Question unanswered | Call fails `timeout`, run continues | Ask.ts |
| Operation (title, facts, summary) fails | `operation.failed` (`operation.skipped` when no call was made), answer unchanged, turn continues | `operations/RunOperation.ts` |
| Commit sink refuses an event | `AiCommitError` thrown out of the run; observe-only `turn.ended` `failed` | Emitter.ts, Agent.ts |
| Graph or node bug | Thrown; side calls cancelled and awaited first | Graph.ts `run`, Agent.ts |
| Subagent budget spent | Lead's call fails `subagent_exhausted`, lead continues | Delegates.ts |

Every non-complete ending carries an `AiTurnCause` with a code from a closed vocabulary ([records/Cause.ts](../packages/agent/src/records/Cause.ts));
building it never throws into the turn (`safeCause`).

## 9. How tests drive the loop

The stress mock provider (`plugin-providers/src/Stress.ts`, docs/PLUGINS.md) is the timed, seeded cousin of the fake: scripts with latency, deltas, thinking, tool calls and faults, played through `stream()` with abort-safe timers.

The fake provider ([plugin-providers/src/Fake.ts](../plugins/providers/src/Fake.ts)) is a `ScriptedBinding`: a list of
replies (text, or text plus scripted tool calls, with optional usage) that cycles by default and records every context it is
sent. Its `stream()` yields a single value, the terminal generation, so a request run with the default `stream: true` goes
through the stream path (`step.generator.stream`, `drain`) but produces no `model.delta` events; `generate()` returns the same
reply directly. The loop tests use `ScriptedGenerator` in [tests/agent/EngineSupport.ts](../tests/agent/EngineSupport.ts),
which has the same shape (`stream` yields one scripted value) and `recordingStep`, which builds a step that collects events; BDD
worlds ([tests/bdd/World.ts](../tests/bdd/World.ts)) build agents on `ScriptedGenerator` too, so scenarios run the streaming
path by default. [tests/agent/EngineModelCall.test.ts](../tests/agent/EngineModelCall.test.ts) tests `callModel` directly: a
hand-written streaming generator (an `AiCall` that announces, yields text deltas, then finishes) is used to assert the order
`model.requested, model.delta, model.delta, model.generated` and `messageId` on the deltas; a non-`AiCall` generator with
`extra: { stream: false }` shows `model.requested` emitted by the loop with `providerId` null; a cancel during a stream returns a
`canceled` error with no `model.failed` or `model.generated`; a stream with no terminal value returns `stream_incomplete`; and
thinking tags are split into reasoning deltas. Steering tests (`tests/agent/EngineSteering.test.ts`) run non-streaming with an
inject submitted from inside the generator. Gherkin scenarios under `tests/bdd/features/fake` (approvals, budget, tools,
sub_agents, jobs ...) run the real graph on a scripted model, per [TESTING.md](TESTING.md).

## 10. Where to look in code

| Question | File |
|---|---|
| What does `request()` do, how is a run built | [Agent.ts](../packages/agent/src/Agent.ts), [Run.ts](../packages/agent/src/Run.ts) |
| Request fields and defaults | [Request.ts](../packages/agent/src/Request.ts) |
| Start, end, response | [Turn.ts](../packages/agent/src/Turn.ts), [Response.ts](../packages/agent/src/Response.ts) |
| The graph walker, gates, ends, redirect, suspend | [engine/Graph.ts](../packages/agent/src/engine/Graph.ts) |
| Node contract, outcomes | [engine/Node.ts](../packages/agent/src/engine/Node.ts) |
| Model call, streaming, deltas | [engine/ModelCall.ts](../packages/agent/src/engine/ModelCall.ts) |
| Cap/window recovery | [engine/Recovery.ts](../packages/agent/src/engine/Recovery.ts) |
| Budget judgment | [engine/Budget.ts](../packages/agent/src/engine/Budget.ts) |
| Steering and cancel | [engine/Steering.ts](../packages/agent/src/engine/Steering.ts), [engine/Step.ts](../packages/agent/src/engine/Step.ts), [engine/Transcript.ts](../packages/agent/src/engine/Transcript.ts) |
| Default loop and final-answer rule | [default/graphs/Default.ts](../packages/agent/src/default/graphs/Default.ts), [default/Rules.ts](../packages/agent/src/default/Rules.ts) |
| Conversation graph (summarize, title, facts) | [default/graphs/Conversation.ts](../packages/agent/src/default/graphs/Conversation.ts), [default/nodes/](../packages/agent/src/default/nodes) (one file per node; `Operations.ts` re-exports them) |
| Nodes | [Generate](../packages/agent/src/default/nodes/Generate.ts), [Approval](../packages/agent/src/default/nodes/Approval.ts), [Ask](../packages/agent/src/default/nodes/Ask.ts), [RunTools](../packages/agent/src/default/nodes/RunTools.ts), [Close](../packages/agent/src/default/nodes/Close.ts) |
| Events: kinds, emitter, subscriptions | [events/Kinds.ts](../packages/agent/src/events/Kinds.ts), [events/Emitter.ts](../packages/agent/src/events/Emitter.ts), [events/Subscriptions.ts](../packages/agent/src/events/Subscriptions.ts) |
| Tool port, batch, permissions | [tools/Contract.ts](../packages/agent/src/tools/Contract.ts), [tools/Execution.ts](../packages/agent/src/tools/Execution.ts), [tools/Permissions.ts](../packages/agent/src/tools/Permissions.ts) |
| Assignments | [Delegates.ts](../packages/agent/src/Delegates.ts) |
| Non-graph harness reporting | [harness/Drive.ts](../packages/agent/src/harness/Drive.ts) |
