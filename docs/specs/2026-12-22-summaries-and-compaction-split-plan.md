# Split summaries and compaction into two operations: reviewed plan

Status: Built (all four phases), reviewed against the code on 2026-12-22. Phase 1 built: aspect `compaction`, `compaction.context`, settings read fallback, sessions and agent reads, app views, docs. Phase 2 built: checkpoint fields, branching copy, cadence options (`every_turns`, `every_messages`, `every_tokens`), producer job; it changes nothing the model sees. Phase 3 built: `AiContextCompacted`, `availableSummaries` hydrated at turn start, the `Compact` node stages, `prune_tool_outputs` default off, journal separator. Phase 4 built: `apply_checkpoints` (`on_threshold` default, `on_cadence` at turn start, quantized in steps of 4 turns) and the app control. Deviations and gaps: the host does not set `SessionEnv.startCheckpoint`, so no background checkpoint starts yet; no bus event is published for checkpoints; the `PostCompact` hook does not fire for `AiContextCompacted`; a checkpoint binds at turn start only, except a window-safety compaction mid-turn. Behaviour is in docs/COMPACTION.md.

## Goal

Today one operation, `summaries.session`, does two jobs:

- **Summarization**: write a checkpoint of the earlier conversation (a model call).
- **Compaction**: decide when the model input is too big, and shrink it before `GENERATE`.

After the split there are two operations with their own settings, tab and owner. Summarization produces checkpoints. Compaction decides when and how to use them.

## Review of the proposed plan

### What the code confirms

| Claim | Evidence |
|---|---|
| One operation id backs both jobs | `OPERATIONS["summaries.session"]` in `core/src/operations/Names.ts:147`. Its options mix `strategy`, `window_tokens` with `over_ratio`, `keep_recent_*` (`Options.ts:63`). |
| Compaction is a synchronous node before `GENERATE` | `compactionNode` / `compacted` in `sessions/src/graphs/Compaction.ts:21`; the node is `Summarize`. |
| The summary table exists but history does not read it | `TurnExecute.ts:127-130` reads `uow.turns` and `uow.messages` only and applies `fittedTurns`. |
| `/compact` runs the same operation | `plugin-commands/src/Turns.ts:39`, `SessionOperationRuns.ts:260` (`summaryNow`). |
| A lock-free runner already exists | `runSessionOperationApart` (`SessionOperationRuns.ts:180`) makes the model call outside the unit. It is the base for a background producer. |

### What the plan gets wrong or leaves out

1. **"Closed turns are immutable, so a late summary cannot append messages" is too strong.** `storeSummary` (`SessionOperationRuns.ts:298`) already appends the summary messages to the head turn of an idle session after it closed (manual `/compact`). The real constraint is branching: `branchIn` shares turns, `branchFromMessage` copies turns, and neither copies summary rows. Keep the conclusion (checkpoints live in their own rows), but correct the reason.
2. **`HistoryStrategy.Window` has no home.** `strategy: window` and `window_tokens` trim history without any model call. They belong to Compaction, not Summarization. The plan moves only the ratio fields.
3. **No settings migration.** Stored configs hold compaction fields under `summaries.session`. The split needs a read fallback (old key, same fields) and a write to the new key. Without it every saved profile silently loses its compaction settings.
4. **`compaction.context` is not a model operation.** An operation here has a prompt id, endpoints and a model address (`entry({ aspect, operation, endpoints, ... })`). Compaction by itself makes no call: Stage 3 calls the summarizer. Decision: Compaction owns options and `enabled` only. The model, prompt and budget stay on `summaries.session`. The Compaction tab says so and links to it.
5. **`ASPECT_IDS` is a closed list** (`Names.ts:186`), with an options schema per aspect, a catalogue row (`host/OperationCatalogue.ts`), a view scope (`ViewScopes.ts`) and a trace kind (`plugin-trace/Builder.ts:30`). A new aspect `compaction` touches all of these. The plan lists none.
6. **Events and records depend on the old shape.** `AiSummarized`, `PostCompact` (`hooks/events/PostCompact.ts:38`), `plugin-agent/Host.ts:91`, `OperationRuns.ts:158`, notifications and the journal projection read `summaries.session` runs. Splitting the record (`AiContextCompacted`) must keep the old record readable for stored sessions.
7. **Stage 2 (deterministic shrink) overlaps `Recovery.shrink`.** Lifting it into the proactive path is a behavior change with its own risk (the model sees cut tool output earlier). Treat it as its own phase with tests.
8. **Evidence gate.** The summarize prompt must not change in this work. Only options, wiring and storage change.

### The eager versus lazy choice

Prompt caching (`docs/CACHING.md`) makes eager substitution cost one cold turn at each cadence boundary. Decision: default to lazy (`apply_checkpoints: "on_threshold"`), allow `"on_cadence"` later. Lazy needs no change to what the model sees until the threshold, so it can ship after the split with no cache effect.

## Target design

| | **Summarization** `summaries.session` | **Compaction** `compaction.context` (new aspect) |
|---|---|---|
| Job | Write a checkpoint (model call, prompt `op_summarize`). | Decide when to shrink, and how. |
| Options | `guidance`, `keep_messages` budget, and (phase 2) `every_turns`, `every_messages`, `every_tokens`. | `enabled`, `strategy` (`summarize` or `window`), `window_tokens`, `over_ratio`, `summarize_over_tokens`, `keep_recent_turns`, `keep_recent_batches`; later `apply_checkpoints`, `prune_tool_outputs`. |
| Runs | On demand (`/compact`, the node) and, in phase 2, in the background. | Before `GENERATE`, on model switch, on `/compact`. |
| Model call | Yes. | None itself. It calls the summarizer when needed. |

Transition table for the node (phase 1 keeps it unchanged: one state, "over threshold, summarize now"):

| State | Event | Next |
|---|---|---|
| Under threshold | arrive at `GENERATE` | Send as is. |
| Over threshold | arrive at `GENERATE` | Summarize (phase 1). Apply ready checkpoint, then shrink, then summarize the gap (phase 3). |
| Summarizer failed | any | Keep the transcript, report the failure, retry on the next arrival. |

## Phases

### Phase 1: the split, no behavior change

Slice: a user opens Settings, sees **Summaries** and **Compaction** as two views, and edits each. Nothing the model receives changes.

1. `core`: add aspect `compaction` with `compaction.context` and its options schema (`CompactionOptionsSchema`: the compaction fields above). Remove those fields from `SessionSummaryOptionsSchema`. Keep `guidance` there.
2. `core`: settings read fallback. When `compaction.context` has no stored value, read the old fields from `summaries.session`. Writes go to the new key. A guard test fixes the fallback.
3. `sessions/graphs/Compaction.ts` and `TurnExecute.ts`: read compaction options from `compaction.context`. `HistoryOptions` (`Context.ts:7`) moves with them.
4. `host/OperationCatalogue.ts`, `ViewScopes.ts`, `Catalogue.ts` (app): the Compaction view edits `compaction.context`; the Summaries view shows `summaries.session` and `summaries.turn`.
5. `agent`: the `Summarize` node keeps its name and the summarizer call; it reads its thresholds from the new options. `/compact` still runs `summaries.session`.
6. `plugin-trace`, `PostCompact`, `OperationRuns`: no change in what they match (they match the run, which stays `summaries.session`). Add a trace kind only if the aspect produces runs; it does not in phase 1.
7. Docs: `docs/COMPACTION.md` (options now under `compaction.context`), operations page, `docs/specs/README.md`.

Tests (one behavior each, table-driven):

- settings fallback: a table of (old only, new only, both) giving the value used;
- the node reads `over_ratio` and `keep_recent_turns` from `compaction.context`;
- the schemas: `summaries.session` rejects a compaction field, `compaction.context` accepts it;
- catalogue: each view lists the right operations.

Verify with `bun run golden`, `bun run docs:check`, `bun run test:guards`.

### Phase 2: background checkpoint producer (optional)

- Extend `SessionSummary` (`records/Summary.ts`): `coveredTurnIds`, `kept`, `skills`, `producedBy`, keep `tokenCount`/`replacedTokenCount`.
- Cadence options `every_turns`, `every_messages`, `every_tokens` on `summaries.session`.
- At turn close, when a cadence counter passes, start a job on the `runSessionOperationApart` pattern. A stale head means the job drops its result.
- Branching: read checkpoints by covered turns on the active timeline; copy matching rows in `branchFromMessage`.
- No change to what the model sees: nothing reads the rows yet.

### Phase 3: Compact node stages (optional)

- New record `AiContextCompacted` (`activeSummaryId`, `covers`, `tokensBefore`, `tokensAfter`). Old `AiSummarized` stays readable.
- Hydrate `availableSummaries` on `AiAgentContext`; a checkpoint hides nothing until an `AiContextCompacted` names it.
- Stage 1 apply a ready checkpoint (no call). Stage 2 deterministic shrink. Stage 3 summarize the gap, chaining `<previous_summary>`.
- Bind checkpoints only at turn start, except a window-safety compaction mid-turn.

### Phase 4: apply policy (optional)

- `apply_checkpoints`: `on_threshold` (default) or `on_cadence` (quantized, at least 6 turns). Built: the option, the Compact node rule and the Settings > Sessions > Compaction select. See docs/COMPACTION.md.

## Risks

- Stored settings. The fallback (phase 1, step 2) is the main risk. Test it before anything else.
- The golden fast tier covers compaction scenarios (`tests/bdd/plugins/FullLoop/Compaction*.feature`). They must pass unchanged, which proves phase 1 is behavior-neutral.
- Ratchets: the new aspect adds names to `tests/guards`. Use the shared constants; write no stray wire literal.

## Decisions to confirm

1. Phase 1 only now, phases 2 to 4 later (recommended).
2. Compaction holds no model or prompt of its own (recommended).
3. `strategy: window` moves to Compaction (recommended).
