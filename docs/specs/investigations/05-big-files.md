# 05 - Heavy files and code structure (agent-harness, main d59f063)

Read-only. Measured with TS 5.6 compiler API (TS 7 in the repo is the native build with no JS API) in `investigations/metrics.cjs` (value-only graph: `metrics_value.cjs`), `outline.cjs`, `testmap3.cjs`, `lcov.cjs`. Raw output: `metrics.txt`, `metrics_value.txt`, `cov/lcov.info`, `cov.json`.
LOC = non-blank, non-comment lines; "raw" = file lines. Scope: `packages/*/src/**/*.ts`: 413 files, 53,492 LOC, 2,890 functions.
Side effect to disclose: `bun test --coverage` was run once (1777 tests, 78 files, 0 fail, 264 skipped = Live, 360 s). No tracked file changed (`git status` clean); the bdd suite writes gitignored `tests/bdd/**/.work-*` dirs (1,590 now exist).

## 1. Size and shape

Top 30 files hold 16,823 LOC = 31.4 % of the code. The 12 files >= 700 raw lines hold 9,018 LOC = 16.9 %.

| LOC | raw | exports | modules imported | fan-in | fan-out | file |
|---|---|---|---|---|---|---|
| 946 | 1217 | 5 | 52 | 2 | 40 | agent/src/Agent.ts |
| 926 | 1218 | 18 | 18 | 1 | 8 | agent/src/default/nodes/Operations.ts |
| 922 | 1169 | 20 | 36 | 9 | 25 | sessions/src/services/TurnRunner.ts |
| 904 | 1145 | 11 | 20 | 9 | 18 | agent/src/engine/Graph.ts |
| 868 | 1114 | 36 | 21 | 4 | 16 | sessions/src/services/SessionMemory.ts |
| 748 | 1054 | 176 | 16 | 26 | 10 | agent/src/events/Kinds.ts |
| 714 | 898 | 14 | 14 | 2 | 6 | sessions/src/services/SessionEmbedding.ts |
| 678 | 879 | 7 | 29 | 2 | 19 | sessions/src/Journal.ts |
| 603 | 801 | 22 | 3 | 7 | 1 | sessions/src/Trace.ts |
| 593 | 704 | 3 | 21 | 2 | 17 | agent/src/harness/Drive.ts |
| 564 | 711 | 15 | 19 | 2 | 15 | agent/src/harness/Host.ts |
| 535 | 716 | 37 | 6 | 10 | 5 | core/src/models/Catalogue.ts |
(then Turn 552, Builder 478 (plugin-trace), Messages 477, Cause 470, Memories repo 469, ... see metrics.txt)

Most exports: agent/index.ts 189, Kinds.ts 176 (declarative), tools/index.ts 173, models/index.ts 110 (barrels), then records/Messages 71, sessions/records/Settings 69, models/Capabilities 61, core/Messages 53. Only Kinds, SessionMemory (36), Catalogue (37) are real code with a wide surface.

Most fan-in (the real coupling hubs): sessions/records/index 59, sessions/services/Support 45, agent/tools/Contract 41, sessions/Errors 38, agent/records/Context 33, sessions/Access 32, agent/events/Kinds 26, core/generation/Result 26. Highest fan-out: services/index 41, Agent.ts 40, agent/index 26, TurnRunner 25, tools/index 24, Turn 21.
Files importing >10 modules: 58 (Agent.ts 52, services/index 41, mikro/UnitOfWork 39, TurnRunner 36, Journal 29, Turn 26, Spec 26, Operations 18 ...).

Longest functions (lines, cyclomatic proxy = 1 + if/for/while/case/catch/?:/&&/||/??):

| len | cc | function |
|---|---|---|
| 297 | 70 | agent/Turn.ts:130 `start` |
| 268 | 75 | plugin-trace/Builder.ts:122 `addTurn` |
| 265 | 57 | sessions/TurnRunner.ts:460 `executeClaimed` |
| 228 | 53 | agent/Agent.ts:880 `AiAgent.runTurn` (inner `body` 165 lines, cc 42) |
| 218 | 41 | agent/tools/Builtin.ts:124 `builtinTools` |
| 179 | 55 | sessions/SessionHistorySearch.ts:134 `searchSessionHistory` |
| 174 | 40 | sessions/SessionEmbedding.ts:577 `embedJobs` |
| 139 | 26 | agent/harness/Drive.ts:510 `consume` |
| 127 | 38 | storage/repositories/Memories.ts:419 `MikroSessionMemoryRepository.search` |
| 124 | 32 | core/operations/Summarize.ts:92 `summarize` |
| 115 | 23 | **Operations.ts:949 `Summarize.run`** |
| 112 | 23 | engine/Graph.ts:402 `AiGraph.walk` |
Highest cc beyond those: QueueDrain.drainQueue 38, runProcess 34, Graph.build 33, Agent ctor 33, SessionMemory.searchSessionMemory 33, Normaliser.one 32. (Full top-40 lists in metrics.txt.)

Classes with >15 members (29): AiSubscriptions 55, **SessionJournal 54**, **AiAgent 50**, **AiGraph 44**, AiCall 42, TraceWriter 40, Kernel 38, Reloader 38, **MikroSessionMemoryRepository 37**, AiHost 30, Normaliser 30, CodexBinding 30, MikroSessionUnitOfWork 28, ClaudeCodeBinding 27, MikroSessionTurnRepository 27, CliHarness 26, MikroUnit 25, AiAgentRun 23, harness `Turn` 23, AiClient 22, McpRuntime 20, PiBinding 20, AiEmitter 19, **Summarize 18**, InMemoryCatalogue 17, ResponsesStreamEncoder 17, OllamaBinding 16, TurnEvents 16, MikroSessionRepository 16.

Import cycles
- Package level: **0** (agent -> core; sessions -> core, agent; storage -> sessions, core, agent; harnesses -> agent, core; plugins -> ...). Clean DAG.
- File level, value imports only (type-only imports excluded): **3 SCCs**
  1. `core/bindings/Defaults.ts` <-> `bindings/index.ts` (2 files).
  2. `sessions/services/SessionHistorySearch.ts` <-> `SessionMemory.ts` (SessionMemory imports `NO_DISTINCTIVE_WORDS` from HistorySearch; HistorySearch imports `queryVector` from SessionMemory).
  3. **8 files around TurnRunner**: TurnRunner -> {QueueDrain, SessionJobs, SessionSubAgents}; QueueDrain -> TurnRunner (`createTurn, loadRunSettings, newTurnRequest`); SessionQueue -> {QueueDrain, TurnRunner (`loadRunSettings`)}; SessionJobs -> SessionQueue; SessionRecovery -> {QueueDrain, SessionJobs, TurnRunner (`INLINE`)}; SessionCancel -> {QueueDrain, SessionRecovery}; SessionTurns -> TurnRunner (`createTurn, executeClaimed, isTurnResult, newTurnRequest`); SessionSubAgents -> {SessionCancel, SessionTurns}.
- Including `import type`: one extra SCC of **63 files** in `packages/agent/src` (Agent, Turn, Run, Request, Response, engine/*, events/*, records/*, tools/*, default/*, harness/*). It is type-level only (nothing breaks at runtime), but it means no file in agent/src can be understood or tested in isolation, and Operations.ts is inside it (via records/Context, engine/Step, events/Kinds).
- Per-file fan-in/fan-out for every file is in `metrics.txt`/`rows` (top lists above).

## 2. Test and coverage picture (bun --coverage, lcov)

Overall packages/*/src line coverage 79.9 % (28,832/36,063). Heavy files:

| file | lines cov | funcs | how it is tested |
|---|---|---|---|
| events/Kinds.ts | 99 % | 4/16 | everything touches it; declarative |
| core/models/Catalogue.ts | 98 % | 46/49 | 4 direct unit files (ModelsCatalogue 19 refs, ClientBind, ModelsLimitsAndParameters, EmbeddingInputs). Best guarded |
| Agent.ts | 92 % | 52/53 | 12 test files import it (Agent.test.ts, Delegates, Jobs, Run ...), unit-level |
| Turn.ts | 87 % | 20/21 | tests/agent/Turn.test.ts + loop tests |
| SessionEmbedding.ts | 88 % | 61/64 | **0 unit tests; bdd only** (SearchEmbed, SearchAuditEmbed, SearchE2E, SearchLive steps) |
| TurnRunner.ts | 85 % | 53/57 | 2 direct importers (JobsSupport, ServicesCDurability.test) + bdd; most paths via SessionTurns |
| Journal.ts | 85 % | 43/49 | tests/sessions/JournalCommit.test.ts + bdd StorageJournalSteps; uncovered: heartbeat cancel/steer/answer (377-379, 452-499), projections 723-748 |
| Memories repo | 82 % | 57/69 | tests/sessions/MemoryRanking.test.ts + bdd; tombstones 307-342 and `page`/`requeue` mostly uncovered |
| Graph.ts | 75 % | 51/63 | 4 unit files (EngineGraph, EngineSteering, DefaultApproval, DefaultSupport); uncovered: builder edits `replace/remove/before/insert` (256-370), `joined` 892-911, parts of walk 483-664 |
| **Operations.ts** | **68 %** | 61/92 | see below |
| Trace.ts | 59 % | 32/65 | bdd only; `FallbackTraceStore`, `SplitTraceStore`, `MemoryTraceStore` (159-298) uncovered |
| Drive.ts | 56 % | 20/39 | no direct importer; `consume` partly |
| **SessionMemory.ts** | **43 %** | 27/45 | **bdd only** (Memory, SearchAudit, SearchQuery steps); `addSessionMemory`, `editSessionMemory`, `removeSessionMemory`, `removeEverywhere`, `factOf`, `changed` (lines 99-228, 298-326, 388-502) never run in the offline suite |
| harness/Host.ts | 31 % | 12/37 | no test file names an export; `approve` 465-555 and `question` 373-436 uncovered |

Operations.ts by region (covered/lines):
- `Operation.run` base 22/27 (uncovered: cap-spent branch 174-175, cancel branch 182, `required` failure 186).
- **Title 15/45, firstSentenceTitle + FirstTitle 1/20, Classify 3/38, Decide 3/36**: the title node (`about`, `call`, `fallback`, `record`), the first-sentence stand-in, Classify and Decide are only constructed, never executed, in the offline suite. `Title` is wired into the default Conversation graph, so a title regression ships silently.
- **Alongside 2/19, Announcing 3/25**, Afterwards 20/32 (`later: true` path 717-725 and the throw/cancel/failed merges 731-744 uncovered).
- FactExtraction 40/42, TurnSummary 25/26, MemoryRecall 98/105 (judge cap-spent 645-646 and the cancel wrapper 668 uncovered), Summarize.run 93/97 and helpers 55/59.
- `capSpent` failing branch and `nothingToRead` (1198-1211) uncovered.
Tests that touch it: `tests/agent/Compaction.test.ts` (11 `new Summarize`, the only direct unit test), `tests/bdd/plugins/PromptsFixes/Side/SideSteps.ts` (Summarize, Outside.feature), bdd Memory/Recall.feature + Lifecycle + Memory.feature (MemoryRecall, FactExtraction via `sessions/graphs/Compaction.ts`), `tests/core/Summaries.test.ts` (the core operation functions, not the nodes), `tests/agent/Agent.test.ts:500` (the by-hand `agent.title`, i.e. a different code path), `tests/agent/Run.test.ts` (Afterwards later). **`tests/bdd/plugins/SearchAudit/DataBlockSteps.ts:71` reads the source text of `agent/src/default/nodes/Operations.ts` by path** to audit prompt tags: a move that deletes the path makes it throw.

## 3. Operations.ts in depth (1217 lines, 926 LOC)

### 3.1 Responsibilities in one file (9)
1. `AiRead` + `messagesRead` (lines 90-120): what a node reads (pure).
2. `Operation<R,K>` abstract base (122-206): settings resolution, cap check, call, failure/cancel/required policy, record, completed event.
3. Five operation nodes on that base: `Title` (+`firstSentenceTitle`, `SYSTEM_PROMPT_CHARS`), `Classify`, `Decide`, `FactExtraction`, `TurnSummary` (208-528), plus `FirstTitle` (no model call).
4. `MemoryRecall` (530-679): own copy of the plumbing (`judgeOf`), budgeting, record + 2 events, `Canceled` wrapper class.
5. Graph combinators `Afterwards` (690-749), `Alongside` (751-799) with `deferred`, `firstOf`, `logIfItFailed`, and the `Announcing` generator decorator (823-869): concurrency, not operations at all.
6. `Summarize` (871-1163): a 265-line node with its own plumbing, thresholds (`threshold`, `windowShare`, `size`), two cut algorithms (`covered`, `coveredInTurn`, ~60 lines of pure logic), failure record.
7. Summary text format: `SUMMARY_LEAD`, `KEPT_LEAD`, `summaryBody`, `finishedAnswer`, `DEFAULT_CONTEXT_TOKENS`.
8. Shared helpers `capSpent`, `nothingToRead`.
9. Three singletons `TITLE`, `FACT_EXTRACTION`, `SUMMARIZE`.
`nodes/index.ts` says "one module each"; this is the one file that breaks the rule. 18 exports; 3 external importers by path (`Compaction.test.ts`, `SideSteps.ts`, DataBlockSteps scan) and 3 by barrel (Conversation.ts, sessions/graphs/Compaction.ts, plugin-agent/Host.ts).

### 3.2 The side-call plumbing, counted
Same sequence "resolve settings -> check allowance -> call with standard options -> map cancel/failure -> emit events -> record" written by hand:

| step | sites | where |
|---|---|---|
| settings triple `withSourcePrompt(aiOperationSettings(ops,key),prompts,key)` + `aiOperationsModelFor` | 5 (+1 partial) | `Operation.run` (170), `MemoryRecall.judgeOf` (641), `Summarize.run` (969), `Approval.checkedBy` (329), `Agent.operation` (541); partial: `sessions/Around.ts:61` (`promptGiven`) |
| `capSpent` guard + `operation.failed` event (+ `required` mapping) | 3 | Operation.run 172-176, judgeOf 643-647, Summarize 978-982. **Missing in Approval.checkedBy and Agent.operation** |
| cancel mapping `Canceled -> AiNodeOutput.canceled` | 3 (+Generate, AssistantRouting, Recovery elsewhere) | 180, 666, 1005 |
| `operation.failed` on error | 3 | 184, 670, 1009 |
| `operation.completed` on success | 4 | 191, 608, 1040, Agent.ts:580 |
| standard options `{client: step.generator, caller, stop: step.cancellation.wait(), redact: step.redact, prompt: spec.prompt}` | 8 | 7 operation calls + Approval.checkedBy (343) (+ `Agent.operation` with its own client/redact) |
| `{...spec.options, ..., settings: selectionKnobs(spec)}` merge | 4, **4 different precedences** | `argumentsFor` (own over options), `judgeOf` (options only), Summarize (options, then extra), `Agent.operation` (given over options, knobs over given.settings) |
| zero-usage record `AiUsageSchema.parse({inputTokens:0,outputTokens:0})` | 5 repo-wide (2 here) | 309, 604 |
| redaction | passed through (`step.redact`) in 8 sites; applied inside core operations | n/a |
Per node, `call()` repeats the 7-parameter signature (address, spec, messages, step, caller, stop, context) and the empty-`messages` guard + `nothingToRead` 4 times.
`Summarize` and `MemoryRecall` extend `AiNode` not `Operation` only because their flow does not fit the base (pre-checks before the call; two messages + two events on success; a failure record instead of nothing; a judge nested in a larger node). That is where the base is too narrow, not a design choice.

### 3.3 Duplicated helpers (repo-wide, found while reading)
- `Mutex` (core/models/Catalogue.ts:579) is byte-for-byte `AsyncLock` (sessions/Journal.ts:151).
- `deferred()` in Operations.ts:803 duplicates core/generation/Call.ts:147 (generic).
- `plain()` exists 6 times with different semantics (TurnRunner 246 value-sanitiser, SessionApprovals 73, Support 296, Spec 313 JSON round trip, Serve 118 HTTP response, mikro/Unit 254). Not mergeable blindly; name them.
- `roughTokens` (agent/records/Recall.ts) vs `roughTokenCounter` (core/Tokens): two rough counters (Operations uses both).
- `Agent.turnSummary` (Agent.ts:495-505) re-implements `messagesRead(Turn)` inline (`role.sent && !hidden`), and `sentMessagesOf`; `Agent.factExtraction` re-implements FactExtraction's `known` list. The by-hand and node paths of the same operation are two code paths that must be edited together (and are tested separately: Agent.test.ts vs nothing for the nodes).
- jscpd (token clones, 1.5 % overall, 131 clones) does **not** see any of this: the plumbing differs by identifiers, so it is structural, not textual, duplication. Only 3 clones touch heavy files (TurnRunner 838<>919 close/abandon, 11 lines; SessionEmbedding<>SessionMemoryResolution 9 lines; Settings<>Catalogue 7 lines).

### 3.4 Where the next regression comes from (ranked, with the reason)
1. **Adding or changing an operation touches ~7 places**: `core/operations/*`, `agent/records/Settings.ts` (key), `records/Messages.ts` (schema + `step` record), `events/Kinds.ts` (event), Operations.ts (node), `Agent.ts` (by-hand method + `operation` switch on `key === "summarize"`), `sessions/Around.ts` (no-graph path), `sessions/Journal.ts` (projection `retitle/summary/turnSummary/facts`). A site missed is a silent divergence: the no-graph (CLI harness) path already has its own title/facts/turnSummary makers.
2. **Cap and failure policy is copy-pasted and already inconsistent**: `Approval.checkedBy` and `Agent.operation` never call `capSpent`, so `maxOperationTokens` is enforced for nodes but not for the auto-approval check (spend is recorded as `AiDecided` but not capped). Fixing one site and not the others is the classic edit mistake. Needs a product decision before unifying.
3. **Order-sensitive behaviour nobody tests** (Title 33 %, FirstTitle 5 %, Classify/Decide 8 %): `operation.failed` must be emitted before the `first_sentence` stand-in (`fallback`), `Title.skips` for `once`, `required` mapping, `Canceled -> canceled turn`. The only guard is the live suite.
4. **Summarize order of effects**: threshold (async: reads model capabilities) -> cut -> `worthSummarising` -> only then `capSpent`; the base runs `capSpent` first. Moving Summarize onto the base naively would emit `operation.failed(budget_spent)` when there is nothing to summarise (behaviour change, visible in events/trace). Also `delete args.keepRecent`, `scope: tool_loop|turns`, `estimatedTokensAfter` computed from a hypothetically appended context. Guarded well by Compaction.test.ts (11 cases) but not for events.
5. **Scripted-generator call order**: tests and trace replays script generator answers in call order; `Alongside`+`Announcing` make "first side call goes out before the loop's" a contract. Any change to when `step.cancellation.wait()` or the generator wrap happens reorders calls. Alongside/Announcing: 10 % covered.
6. **Spread-order hazards**: `{ prompt: spec.prompt, ...args }` lets `spec.options.prompt` override `prompt`; `selectionKnobs` last wins. A "tidy" of the object literal changes which setting wins.
7. DataBlockSteps source scan by path (see above).

## 4. Proposals, file by file

Rule for every move: re-export from the old path so imports, docs and `bun test` paths keep working; `bun run check` (typecheck + `bun test`) green after each step; keep `git mv`-style pure moves in their own commits ("mechanical") apart from the commits that change code ("behaviour").

### 4.1 Operations.ts -> `agent/src/default/nodes/operations/`

New files (LOC approx):
```
operations/Read.ts            AiRead, messagesRead                                         ~35   leaf
operations/SideCall.ts        capSpent, nothingToRead, resolveOperation, sideCall,
                              OperationNode (the base)                                      ~190
operations/Title.ts           Title, FirstTitle, firstSentenceTitle, SYSTEM_PROMPT_CHARS    ~130
operations/Classify.ts        Classify                                                      ~50
operations/Decide.ts          Decide                                                        ~50
operations/FactExtraction.ts  FactExtraction                                                ~65
operations/TurnSummary.ts     TurnSummary                                                   ~45
operations/MemoryRecall.ts    MemoryRecall (uses sideCall; no Canceled class)               ~130
operations/Combinators.ts     Afterwards, Alongside, Announcing, deferred, firstOf, logIfItFailed  ~190
operations/SummaryCut.ts      pure: boundariesOf, covered, coveredInTurn, worthSummarising,
                              finishedAnswer, summaryBody, SUMMARY_LEAD, KEPT_LEAD           ~120
operations/Summarize.ts       Summarize, DEFAULT_CONTEXT_TOKENS                             ~230
operations/index.ts           re-exports + TITLE, FACT_EXTRACTION, SUMMARIZE
nodes/Operations.ts           `export * from "./operations/index"` (shim; kept)
```
Dependency map (acyclic; arrows = imports):
```
Read <- SummaryCut
Read <- SideCall <- {Title, Classify, Decide, FactExtraction, TurnSummary, MemoryRecall, Summarize}
SummaryCut <- Summarize
Combinators (imports only engine/Node, engine/Step, core Execution/Generation) - no import from the others
index -> all ; nodes/index.ts -> Operations.ts (shim) -> operations/index
```
External: SideCall depends on engine/Step, engine/Node, events/Kinds, records/{Context,Settings,Messages}, prompts/Source, core/operations (types), core Errors. Nothing in these imports `default/nodes/operations/*`, so no new cycle (the 63-file type SCC is unchanged).

Shared plumbing (sketch; replaces the 3 hand-written copies and the 7-parameter `call`):
```ts
/** What every operation call needs, resolved once from the context. */
export type Resolved = { readonly spec: AiOperationSettings; readonly address: string };
export function resolveOperation(
  context: AiAgentContext, prompts: IPromptSource | null,
  key: AiOperationName, promptId: string = key,           // Approval passes "decide" for "permissionCheck"
): Resolved;                                               // = withSourcePrompt + aiOperationsModelFor, in one place

export type SideCallPlan<R extends Settled> = {
  readonly operation: string;          // event name ("title", "memory_recall", ...)
  readonly node: string;
  readonly key: AiOperationName;
  readonly required: boolean;
  /** Everything that is not the standard options. `std` is {client, caller, stop, redact, prompt, settings, ...spec.options}. */
  readonly run: (call: { address: string; std: StandardOptions; spec: AiOperationSettings }) => Promise<R | AiCallError>;
};
export type SideCallOutcome<R> =
  | { readonly kind: "ok"; readonly result: R }
  | { readonly kind: "budget"; readonly error: AiCallError }      // capSpent; operation.failed already emitted
  | { readonly kind: "failed"; readonly error: AiCallError }      // operation.failed already emitted
  | { readonly kind: "canceled"; readonly message: string };      // no event, as today
export async function sideCall<R extends Settled>(
  step: AiGraphStep, context: AiAgentContext, plan: SideCallPlan<R>, resolved?: Resolved,
): Promise<SideCallOutcome<R>>;
export const completed: (step: AiGraphStep, plan: {operation: string; node: string}, r: Settled) => Promise<void>;
export function standardOptions(step: AiGraphStep, context: AiAgentContext, spec: AiOperationSettings,
                                own?: Readonly<Record<string, unknown>>): StandardOptions;  // the ONE precedence rule

/** The base: prepare -> sideCall -> record. `Summarize` and `Title` override the hooks they need. */
export abstract class OperationNode<R extends Settled> extends AiNode {
  protected abstract readonly operation: string;
  protected abstract readonly key: AiOperationName;
  protected prepare(context: AiAgentContext, step: AiGraphStep): Promise<Prepared | null>;   // was `skips()` (sync); async so Summarize can do threshold+cut here, BEFORE the cap
  protected abstract callWith(p: Prepared, std: StandardOptions, call: {address: string}): Promise<R | AiCallError>;
  protected abstract record(step: AiGraphStep, context: AiAgentContext, r: R, p: Prepared): Promise<readonly AiMessage[]>; // Summarize returns [summary, record] and emits its 2nd event here
  protected fallback(step: AiGraphStep, context: AiAgentContext, error: AiCallError, p: Prepared): Promise<AiNodeOutput>; // Title: first sentence; Summarize: AiSummaryFailed
  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput>;   // final; maps outcome -> AiNodeOutput (required, canceled)
}
```
`MemoryRecall` keeps `extends AiNode` but replaces `judgeOf`'s 35 lines with one `sideCall(...)` and a `switch (outcome.kind)` (the `Canceled` class disappears; `budget`/`failed` both mean "chose nothing, error text"). `Approval.checkedBy` and `Agent.operation` can adopt `resolveOperation` + `standardOptions` (and optionally `sideCall`).

Order of moves
1. (Tests first, behaviour-neutral) Add characterization tests in `tests/agent/OperationNodes.test.ts` with `ScriptedGenerator`/`agentContext` helpers from `Compaction.test.ts`: Title ok / once-skip / fails -> first_sentence stand-in and event order; FirstTitle; Classify/Decide ok + failed + required; cap spent for each node (events + `required`); cancel -> `canceled`; Afterwards later:true and thrown/failed merge; Alongside starts calls in order and dedups re-entry; MemoryRecall judge cap-spent and cancel. This is the safety net for everything below.
2. **Mechanical**: `Read.ts`, `Combinators.ts` (no imports from operations), `SummaryCut.ts` (pure functions extracted from the private methods: they take `shown`, `summaries`, `keepRecentTurns` / `keepRecentBatches`; signature change of private code only), move `Summarize`, then each node into its file; `Operations.ts` becomes the re-export shim. Update `DataBlockSteps.ts:71` to glob `default/nodes/operations/*.ts` (+ shim) in the same commit. Guards: `Compaction.test.ts`, `Side` + `Memory` features, `Summaries.test.ts`, `Run.test.ts`, `bun run check`.
3. **Behaviour-preserving refactor** (code changes): introduce `resolveOperation`/`standardOptions`/`sideCall`/`completed` and migrate `Operation` base (Title/Classify/Decide/FactExtraction/TurnSummary), then `MemoryRecall.judgeOf`. Pin the precedence of `standardOptions` to today's `argumentsFor` and keep `judgeOf`'s "options only" via `own = {}`.
4. Migrate `Summarize` to `OperationNode` with async `prepare` (threshold + cut + `failedThisTurn` before the cap) and `fallback` = `AiSummaryFailed`; assert event sequences unchanged with the step-1 tests.
5. Optional, **behaviour changes needing a decision**: (a) make `Approval.checkedBy` honour `maxOperationTokens` (today it does not); (b) route `Agent.operation` through `sideCall` (it would then also be capped and emit `operation.failed`), or leave it and share only `resolveOperation`; (c) fold `Agent.turnSummary`/`factExtraction` argument building into the node classes' static helpers so the two paths cannot drift.
Risk: steps 1-2 low (move only; the re-export shim keeps 6 importers). Step 3 medium (spread order, event order). Step 4 medium-high (async prepare, ordering of cap vs threshold). Step 5 changes behaviour.

### 4.2 TurnRunner.ts (1168 lines): request type, settings, create, execute, close/suspend/abandon
Responsibilities: (a) `TurnRequest` value + storage codec (`newTurnRequest`, `turnRequestStored/Of`, `plain/copied`, `turnMemoryTags`, 207-340); (b) run settings (`RunSettings`, `loadRunSettings`, `ensureCanRun`, `turnSettings`, 126-206); (c) `createTurn` (340-390), `runTurn` (400-438); (d) `executeClaimed` 265 lines (prepare history, span, journal, agent build, approver, recall, heartbeat, run loop, close); (e) end-of-turn: `failed`, `endEdges`, `takenOver`, `closeOnceMore`, `close`, `writeSpend`, `suspend`, `resumption`, `firstDeadline`, `stateOf`, `finishTrace`, `reconcileSpan`, `abandon`, `abandonedCause` (~430 lines).
Split (all under `sessions/src/services/turn/`, old path re-exports):
```
TurnRequest.ts   TurnRequest, newTurnRequest, turnRequestStored/Of, turnMemoryTags, TurnResult, isTurnResult, INLINE, TURN_LOST, CONNECTION_LOST   leaf
RunSettings.ts   RunSettings, loadRunSettings, ensureCanRun, turnSettings                                                                         -> Support
TurnCreate.ts    createTurn, latestOnTurns                                                                                                       -> TurnRequest, RunSettings
TurnClose.ts     closeOnceMore, close, writeSpend, endFeed, stateOf, takenOver, lostConnection                                                   -> Support
TurnAbandon.ts   failed, abandon, abandonedCause, reconcileSpan, finishTrace, endEdges, StoppedIterating                                         -> TurnClose
TurnSuspend.ts   suspend, resumption, firstDeadline                                                                                             -> TurnClose
TurnRunner.ts    runTurn, executeClaimed (+ re-exports)                                                                                          -> all above, SessionJobs, SessionSubAgents, QueueDrain
```
This removes **two of the three cycle legs**: QueueDrain, SessionQueue, SessionRecovery would import `TurnCreate/RunSettings/TurnRequest` (leaves) instead of TurnRunner. The third leg (TurnRunner -> SessionSubAgents -> SessionTurns -> TurnRunner) needs one signature change: `executeClaimed(..., { run, delegates })` where SessionTurns (the caller) passes `delegates: (env, sessionId, turnId, approver) => new SessionDelegateRunner(...)`; same for `jobs` if wanted. Mechanical: (a)(b)(c)(e) moves. Behaviour-neutral but signature-changing: the injection. Later (not now): cut `executeClaimed` into `prepareTurn` (lines 469-513, returns settings/policy/history/span) and `buildRun` (537-664).
Tests that guard: `tests/sessions/ServicesCDurability.test.ts`, `JobsSupport.ts` helpers, SubAgentSupport, bdd Storage*Steps, takeover/recovery suites; coverage gap in the move set: `ensureCanRun` refusals 193-200, `takenOver`/`lostConnection` 782-823, `reconcileSpan` 1052-1088 (add tests before moving (e)). Risk: medium for the cycle break (module init order), low for the rest.

### 4.3 SessionMemory.ts (1113 lines, 43 % covered)
Responsibilities: CRUD + history (list/add/get/edit/remove/members/everywhere, 109-614), search (queryVector, scan, lookUp, hitFact, 618-960), import/history (969-1109).
```
memory/MemoryRead.ts     listSessionMemory, getSessionMemory, memoryHistory, sessionMemoryMembers, factOf, tagged
memory/MemoryWrite.ts    addSessionMemory, editSessionMemory, changed, currentOf, memoryAndSession, requireKind, tagsChecked
memory/MemoryRemove.ts   removeSessionMemory, removeEverywhere, everywhereBoundary, notAdministered
memory/MemorySearch.ts   searchSessionMemory, scanSessionMemory, lookUpSessionMemory, hitFact, modeNeeds, embeddingSettings
memory/QueryVector.ts    queryVector (+ embeddingSettings)  <- also imported by SessionHistorySearch
memory/MemoryImport.ts   importSessionMemories
SessionMemory.ts         re-exports (services/index.ts unchanged)
```
Cycle fix: move `NO_DISTINCTIVE_WORDS` to `search/Terms.ts` (it is about query terms) and `queryVector` to `QueryVector.ts`; both SessionMemory and SessionHistorySearch import the leaves. Order: leaves first (mechanical), then write/remove/read/search. Guards: only bdd Memory/SearchQuery/SearchAudit steps, and those leave add/edit/remove/removeEverywhere unrun in the offline suite: add unit tests (`tests/sessions/MemoryCrud.test.ts` with the in-memory UoW used by the bdd steps) **before** the move. Risk: low-medium; all functions are free functions with explicit params, so moves are truly mechanical.

### 4.4 SessionEmbedding.ts (897 lines, bdd-only, 88 % covered)
```
embedding/EmbedModel.ts   profileOf, callModel, recordEmbeddingUsage, vectorsOf, attempt, byTenant, Tally, outcome types, emptyOutcome, addInto
embedding/EmbedFacts.ts   embedFacts, resolveAll                       -> EmbedModel, SessionMemoryResolution
embedding/EmbedJobs.ts    planEdge, embedJobs (174 lines)              -> EmbedModel
SessionEmbedding.ts       embedPending, failWithoutModel, drainEmbeddings, requeueEmbeddings, constants (re-exports)
```
Mechanical, then (behaviour-neutral, separate commit) split `embedJobs` (cc 40) into plan / embed / write functions. Guards: bdd SearchEmbed, SearchAuditEmbed, SearchE2E, Memory steps (+ SearchLive skipped). Lock order (holdKeys, ascending advisory keys) is the invariant to keep: do not reorder calls when splitting `embedJobs`. Risk medium (concurrency invariants; no unit tests), so add one unit test around `embedPending` partial-failure/`given_up` first.

### 4.5 Journal.ts (878 lines, `SessionJournal` 54 members, 665 lines)
Roles: event -> rows (`apply`, `message`, `store`, `begin`, `project`, `asked`, `decided`, `generated`, `steerApplied`, `call`), heartbeat/cancel/steer/answer polling (`startHeartbeat`, `stopHeartbeat`, `beating`, `heartbeat`, `pulse`, ~130 lines), after-turn projections (`retitle`, `summary`, `turnSummary`, `facts`, `tombstoned`, ~150 lines: these interpret the records Operations.ts produces), pricing (`cost`), `reading`, policy types, `AsyncLock`, `sleepUntil`.
```
journal/JournalPolicy.ts       JournalPolicy, newJournalPolicy, journalPolicyOf, STEERS                  leaf (mechanical)
core/Lock.ts                   Mutex (replaces Journal.AsyncLock and Catalogue.Mutex)                  leaf (mechanical, 3-line imports)
journal/JournalProjections.ts  title/summary/turnSummary/facts writers as functions taking a small `JournalScope {uow, session, turn, policy, record}` (mechanical-ish: `this` -> scope)
journal/JournalHeartbeat.ts    class TurnHeartbeat composed into SessionJournal (needs lock, lastEventAt, cancelSent, steered, asking, awaiting): not mechanical
Journal.ts                     SessionJournal: handle/apply/commit/cost/reading
```
Do Policy + Lock + Projections; leave heartbeat unless needed (shared mutable fields `failed`, `lock`, `lastEventAt` make it the risky cut). Guards: `tests/sessions/JournalCommit.test.ts` (3 export refs), bdd StorageJournalSteps/Side steps; heartbeat paths 377-379 and 452-499 are uncovered, so write a test for cancel/steer/answer before touching them. Risk: Policy/Lock low, Projections medium, Heartbeat high.

### 4.6 Agent.ts (1217 lines, `AiAgent` 50 members, `runTurn` cc 53)
Roles: options/identity, `contextFrom`, **by-hand operations** (title/summarize/factExtraction/turnSummary/classify/decide + `operation()`, 455-592), `request`/`resume`/`asked`, `runTurn` (228 lines: build graph run, emit, settle), subscribers, pricer, jobs, delegates.
```
agent/AgentOperations.ts   class AgentOperations { title, summarize, factExtraction, turnSummary, classify, decide, #operation }; AiAgent keeps one-line delegating methods (public API unchanged)
agent/AgentSettle.ts       settler, emitRefused, announceAbort, userIndexes (already free functions; mechanical)
agent/AgentTurn.ts         runTurn body as `runAgentTurn(self: AgentInternals, ...)` (not mechanical: private fields -> a narrow interface)
```
AgentOperations shares `resolveOperation`/`standardOptions` from 4.1 (step 3 and 5c). Guards: `tests/agent/Agent.test.ts` (title announce case 500), Delegates, Jobs, Run, Records tests; 92 % covered, the best-tested heavy file, so it is the cheapest to change safely. Risk: operations extraction low; runTurn medium.

### 4.7 Graph.ts (1144 lines, `AiGraph` 44 members, 912 lines)
Roles: immutable builder (`extend, insert, replace, remove, prepend, before, copy, named, listed, position`, ~170), describe (`describe, toMermaid`), executor (`run, walk` 112 lines, `chosen, routed, afterRouting, budget, injected, redirected, suspended, end, joined`, ~500), build/validation (`build` 99 lines, `transitionEdges`, `routingEdges`).
```
engine/GraphBuilder.ts   builder edits + edge/validation helpers (edge, sourceOf, reach)
engine/GraphWalk.ts      walk + routing + suspend/end/joined (receives the built graph as data)
engine/GraphDescribe.ts  describe/toMermaid
engine/Graph.ts          AiGraph facade composing the three (public API unchanged)
```
Not mechanical (class split over shared private state): schedule after Operations/TurnRunner. Guards: 4 unit files (EngineGraph, EngineSteering, DefaultApproval, DefaultSupport); coverage 75 %: builder edits (`replace/remove/before/insert`, 256-370) and `joined` (892-911) uncovered, so add tests first (the default graphs are built from exactly these edits: `Conversation.ts` uses `before/replace/prepend`). Risk high.

### 4.8 Smaller / safe splits (mostly mechanical)
- **Catalogue.ts (715, 98 % covered, 4 direct unit files)**: `CatalogueSchemas.ts` (zod schemas 35-250), `CatalogueResolve.ts` (resolve + merge helpers 283-460, `resolveAddress`, `listResolved`), `InMemoryCatalogue.ts` (class, uses `core/Lock.Mutex`), `Catalogue.ts` re-exports. Lowest-risk split in the repo.
- **Trace.ts (800, 59 %)**: `TraceStore.ts` (interface, Memory, Local), `TraceStoreCombinators.ts` (Fallback, Split), `TraceWriter.ts`, `TraceRead.ts`; coverage gap on combinators (159-298): add tests first.
- **Memories.ts repo (546, class 37 members, `search` 127 lines)**: split `ISessionMemoryRepository` into role interfaces (facts, embedding queue `claimUnembedded/claimUnresolved/requeue/embeddingStatus`, boundary+cluster, tombstones/changes, search) extended by one; implement as 4 small classes behind the existing facade. Touches the sessions repository interface (types only). Tombstones 307-342 and `requeue`/`page` need tests first.
- **Kinds.ts (1053, 99 % covered, declarative)**: only if wanted: `events/kinds/{Turn,Model,Tool,Ask,Operation,Graph,Memory,Control}.ts` + registry; low value, leave last.
- **Host.ts (31 %) / Drive.ts (56 %)**: split `Turn` class (307 lines) and `consume` (139 lines) out of Drive; `approve`/`question` out of AiHost: not before they have tests (the no-graph harness path is the least tested part of a heavy file).

## 5. Suggested order (value / risk)
1. Characterization tests for Operations nodes (4.1 step 1) and for SessionMemory CRUD (4.3).
2. Mechanical moves with shims: Operations (4.1 step 2), Catalogue, SessionMemory leaves (also kills cycle #2), TurnRunner leaves (kills 2 of 3 legs of cycle #3), Journal policy + shared `Mutex`.
3. `SideCall`/`OperationNode` refactor (4.1 steps 3-4), then `AgentOperations` (4.6) using the same `resolveOperation`.
4. TurnRunner `delegates` injection (closes cycle #3); `SessionEmbedding` split.
5. Decisions needing product input: honour `maxOperationTokens` in auto-approval; whether `Agent.operation` should be capped.
6. Journal heartbeat, Graph, `runTurn`: only with new tests, last.

## 6. What is mechanical and what changes behaviour
Mechanical (move + re-export, imports only): Read, Combinators, SummaryCut (private -> exported pure fns), per-node files, Catalogue/Trace/Kinds splits, SessionMemory/SessionEmbedding free-function splits, TurnRunner leaves (a)(b)(c)(e), Journal policy, Mutex dedupe, `NO_DISTINCTIVE_WORDS` and `queryVector` relocation (breaks cycle #2).
Signature-only (no runtime change): `executeClaimed` delegates injection, `OperationNode.prepare` replacing `skips`, `ISessionMemoryRepository` role interfaces.
Behaviour-affecting if done wrongly: moving Summarize onto the base (cap-before-threshold), unifying spread precedence, routing `Agent.operation` or `Approval.checkedBy` through `sideCall` (adds the cap + `operation.failed` event), splitting `embedJobs` (lock order), Journal heartbeat, Graph walk.
