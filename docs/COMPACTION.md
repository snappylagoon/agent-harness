# Compaction: keeping a conversation inside its model's window

What exists, the rules it follows, how to configure it, and what is not done. Two operations share the work.
`summaries.session` writes a summary (a checkpoint): it holds the model, the prompt and the budget. `compaction.context` decides when
and how the model input shrinks: it holds no model and no prompt. The code is `Compact` (`packages/agent/src/default/nodes/Compact.ts`),
which wraps `Summarize` (`packages/agent/src/default/nodes/Summarize.ts`); the scenarios are `tests/bdd/plugins/FullLoop/Compaction*.feature` and
`tests/agent/Compaction.test.ts`.

## What it is

A conversation that grows past its model's context window is refused by the provider. Compaction puts a **summary** in place of
the earlier part of the conversation **in what the model is sent**. It never rewrites the transcript: the summary is appended as a
`user` message plus an `AiSummarized` record naming the messages it `covers`, and `toContext()` hides the covered messages and shows
the summary where the first of them was. Ids, events and the audit trail do not change.

A `Compact` node sits in front of every arrival at `generate` (the first model call of a turn and the call after each tool
batch). It does nothing until the size passes the threshold. The rules below describe the summarising stage (stage 3, see
[Stages](#stages-the-compact-node)) and the `Summarize` node. The records are two: `AiSummarized` (written by the summarizer;
stored records and old summary runs stay readable) and `AiContextCompacted` (written by `Compact` when it applies a checkpoint or shrinks).

## The rules

1. **The threshold follows Settings.** Apply `over_ratio` (default 70%) to each known limit. Reserve the requested reply
   from the context share, up to half that share. The prompt share already covers input alone. Use the lowest available
   threshold, including any fixed `summarize_over_tokens` cap. If neither limit is available, use the fixed cap directly.
   With no cap or known limit, apply the percentage and reply reserve to a fallback window of 200,000 tokens.
   This estimate does not change the model catalogue. On startup, the built-in Chat settings upgrade from the previous 120,000-token cap if the settings still
   match that built-in version. Customized settings keep their chosen cap.
2. **Size follows provider usage and local tokenization.** After a model call the last reported input and output
   form the base. Appended messages are counted locally. A summary invalidates that base. A cold context includes the
   rendered system message, skills, tool definitions and visible messages. The shared counter in `core/src/TextTokens.ts`
   uses `o200k_base` for text, including tool arguments, results and recall. Message framing adds four tokens. File
   estimates start at 1,600 tokens and grow for large inline documents and audio. Session history windows, summary
   targets and CLI replay use the same text tokenizer. An explicit `counter` still overrides the default.
   On context overflow the built-in loop budgets tool results against 80% of the smaller available input limit,
   charging system content, tool definitions, message framing and cut notices. Only the retry copy changes.
3. **The cut is on a safe boundary.** What is covered ends before a user message that follows a finished answer (or an earlier
   summary), so a tool call is never separated from its result. `keepRecentTurns` (default 2, `KEEP_RECENT_TURNS` in `default/Defaults.ts`) turns stay as they are, the one in
   flight among them. A turn too long on its own has its tool loop cut instead: from just after its question to the end of a
   batch, keeping the last `keepRecentBatches` batches (default 3, `KEEP_RECENT_BATCHES`; a batch is a call and the result of every call in it). A batch with an
   open call (an approval or a job still waiting) is never covered, because a batch is only counted once every call is answered.
4. **It compacts all the way, not just under the line.** Everything before the boundary is covered, so the next summary is a whole
   turn away; there is no thrash around the limit. A summary of nothing but summaries is never made: when the kept turns alone
   are over the limit the node does nothing rather than summarise its own summary at every model call (a defect this audit
   found and fixed). Recovery (below) deals with a call that still overflows.
5. **A failed summary never ends the turn** (unless the node is `required`). It is recorded (`operation.failed` and an
   `AiSummaryFailed` record on the turn), the turn goes on with the context whole, and the node does not try again **in the same
   turn**: a long tool loop would otherwise pay for a failing call at every model call. The next turn tries afresh. The
   summarising call itself corrects an answer that is not valid JSON once (`structured`). If the model then refuses the call as
   too long, `Recovery` (`generation.recovery.shrink`) truncates the largest tool results to a head and a tail, in what is sent
   only. Truncation is deterministic and cannot itself fail; it never summarises.
6. **A cancel is not a failure.** It stops the summarising call and the turn ends canceled. The summary call counts against
   `maxOperationTokens` (an operation's `budget.max_tokens`); a spent allowance skips the run (`operation.skipped`, `budget_spent`). `runOperation` applies it, the same for every operation; the permission check also counts what the batch's earlier checks spent.
7. **What must survive** is the `keep` argument of the summarising call (the typed options of `summaries.session` do not carry it): "Make sure to
   keep: ...". In a tool loop the default is "what has been found, what was tried and failed, and what is left to do for the
   latest request". The question of the turn in flight is never summarised.
8. **A summary is stored whole.** The summary message and the journal's `session_summaries` revision keep the text the model wrote:
   nothing cuts it, and no host screen is needed to keep it. The source messages are stored whole and unscreened, so a summary adds
   no exposure; a screen, where a host has one, only redacts (see `redactedText`, `docs/AGENT_SESSIONS.md`).
9. **The size is a token budget, not a word count** (`operations/Budget.ts`): `clamp(0.25 x source tokens, 300, 6000)`, told to
   the model as the target for the summary text; over 1.5 times it the model is asked once to tighten, then the summary is kept
   whole and recorded `overBudget`. A summary the model could not finish (output limit) is an error. Override with the call's `targetTokens`
   or `budget` argument. A tool result longer than `toolResultChars` (default 2000) is shown with
   `…[N more characters not shown]`.
10. **The summary keeps the user messages that matter.** The model names (`keep_messages`) the earlier user messages most relevant
   to the task; the harness copies them word for word after the summary text, in the same message, each in `<said id="...">`
   and introduced as a record, not new requests. The latest user message of the span is always kept; whole messages only; they
   count against the budget (the model is told the budget less the latest message), and a named message that does not fit is
   skipped. `AiSummarized.keptMessages` / `skippedMessages` and the run's result say which. A previous summary
   goes to the model as `<previous_summary>` without its kept messages.
11. **Kept messages are carried over.** `AiSummarized.kept` holds the kept messages' ids and text. The next compaction reads
   them from that record (never from the summary's text) and offers them to the model again, by id, older first, beside the new
   span's user messages; it can keep or drop each. Kept ones are re-copied word for word. The budget covers the total (summary
   text, the span's latest message, and every kept message), so a carried message that no longer fits is skipped and listed in
   `skippedMessages`, and the total never grows without bound. A record from before carry-over has no `kept` and carries nothing.
   The update rule added to the prompt when there is a previous summary is the prompt `op_summaries_session_update`.
12. **Skill bodies stay.** The summary message gets, after its text, the newest body of each skill that the covered messages (an earlier summary included) carry as a sourced text part (`source: { kind: "skill", name }`), newest first, one per name, until 100,000 characters are spent; a body over 20,000 characters is skipped (`KEPT_SKILL_CHARS`, `KEPT_SKILLS_TOTAL_CHARS` in `Summarize.ts`). The parts keep their source and exact text; `aiMessageText` skips them, so the stored summary and `AiSummarized.body` are unchanged.

## Provenance

- The `summaries.session` run is the record (there is no event of its own): `operation.completed` carries the run, whose result is the
  summary (its text, the messages it covers, the model that wrote it, the call's usage, its `tokens`, the `targetTokens` it was asked
  for and `overBudget`); `operation.failed` carries the error; a spent allowance or a layer that switched the operation off is
  `operation.skipped` (`budget_spent`, `disabled`). The node's PreCompact hook still names the scope and the limit.
- The kernel provenance sink (`plugin-agent` `provenanceSink`) records the summarising model and its provider on that event, like
  any model call, so the trace names the plugin and bundle that served it.
- The session trace (`plugin-trace`) has a `summary` step per compaction (`TraceKind.Summary`) under its turn: what it covers,
  the model, before and after, what the call cost, or `failed` with the error. It is rendered as one line.

## Durability

The summary is a message of the transcript and a record of the turn that made it, so it is stored with the turn and replayed as
it was (sessions never re-summarise what is stored). Verified by scenarios:

- **Reboot / another process**: the next turn is sent the summary and not what it covers.
- **Regenerate**: the regenerated turn keeps the summaries of the turns it shares. **Edit** a turn before the
  summary: the branch shares only the earlier turns, so a summary made on another branch never reaches it.
- **Branch from a message**: copies turns and their messages, so the transcript's summary comes with it and the new session is sent the summary.
  (The copied turns have no trace events of their own, which is how forks always were.)
- `SessionSummary` rows (`getSessionSummary`, `listSessionSummaries`) are a **projection, written only for session graph kinds
  that project `summary` (`chat`)** and only when the agent is built by the sessions runtime. They are about their timeline, are
  not copied by a fork, and are never the source of truth. Sessions on the `operation` and `evaluation` kinds, and agents built
  from the registries, compact without writing them.

## External harnesses

An external harness runs its own loop and manages compaction. When the host opens a new harness session, `conversationPrompt`
packages the instructions, eligible prior messages, recalled memory, and the current request.

- The conversation in that prompt is **what a model would be shown** (`aiAgentContextSentMessages`): a summary our own loop wrote
  in an earlier turn stands in for the messages it covers. Before this audit it was the raw transcript, so a session that moved
  from our loop to a CLI sent the covered messages **and** the summary (the earlier conversation twice).
- Only what was **said** is replayed (user and assistant text), not tool traffic. Stored text attachments in those messages are
  inlined as labelled text (and their attachment link becomes the label); a file that cannot be read keeps its link with a
  short note instead of failing the turn.
- Replay fits the newest messages and any previous summary within the compaction budget above. For a known window,
  replay also limits history to the configured share of the space left after reserving the full reply.
  Instructions, skills, recalled memory, notes and the current request take precedence.
- Codex and ACP sessions that resume a native conversation use the history already held by the harness. The host replays earlier chat
  when it starts a new native conversation.
- A session that switches harness between turns is therefore consistent: the transcript is ours and whole; each harness is shown
  the part it needs.

## Stages: the Compact node

`Compact` (`packages/agent/src/default/nodes/Compact.ts`) wraps `Summarize` in stages. It reads `context.availableSummaries` (stored checkpoints) and writes an `AiContextCompacted` record (`activeSummaryId`, `covers`, `tokensBefore`, `tokensAfter`, `shrunkToolUseIds`, `dedupedSkills`). `AiSummarized` stays readable and is still written by the summarizer.

| State | Meaning | Next |
|---|---|---|
| `measuring` | start | `under_threshold` (fits: no output) or `still_over` |
| `still_over` | over the threshold | `checkpoint_ready` (stage 1 bound a checkpoint, or stage 2 shrunk) or `gap` (nothing left to apply) |
| `checkpoint_ready` | a stage ran, measure again | `done` (fits) or `still_over` |
| `gap` | stage 3: `Summarize` for the uncovered gap, chaining `<previous_summary>` from the latest checkpoint | `done` or `summarizer_failed` |

- Stage 1 applies the newest checkpoint whose covered messages all lie before the `keepRecentTurns` boundary and are not covered yet. It makes no call. A checkpoint in `availableSummaries` hides nothing until a record names it.
- Stage 2 runs only with `prune_tool_outputs` (default off): it cuts tool results older than the recent batches (shared cutter in `engine/Shrink.ts`, also used by the context-window retry) and drops repeated skill payloads. The turn in flight is never touched.
- Checkpoints bind at turn start (the turn has generated nothing yet). The only mid-turn bind is a window-safety compaction, when the size is over the hard limit of the window (`bindCheckpoints`).
- Phase 2 (checkpoints) changes nothing the model sees: a stored checkpoint hides nothing until an `AiContextCompacted` record names it.

### How the host wires it

- **Hydration.** At turn start `executeClaimed` (`packages/sessions/src/services/TurnExecute.ts`) lists the stored checkpoints of the active timeline whose covered turns all lie in the history the turn receives (`uow.summaries.coveringTurns`, then `availableCheckpoints` in `CheckpointHydrate.ts`: newest revision first, with the ids of the covered messages). They go into `context.availableSummaries`. A checkpoint of another timeline, or one that covers a turn outside the history (for example cut off by the `window` strategy), is not listed. Listing hides nothing: the messages the model sees are the same until an `AiContextCompacted` record names a checkpoint. A resumed turn is not hydrated.
- **The node.** `compactionNode` (sessions) and `compactedLoop` (plugin-agent) build `Compact` named `compaction`. `prune_tool_outputs` comes from `operations.compaction.options` and is off by default, so with default settings the model input is unchanged. `/compact` and the by-hand summary still use `Summarize` (`compactContext`).
- **Journal.** An `AiContextCompacted` message adds a `compacted` separator to the turn (`projectCompaction`, `JournalProjection.ts`): `tokensBefore` and `tokensAfter` (shown as from > to), `summaryId` and `revision` of the applied checkpoint (null for a shrink only), placement `before` the work of the turn or `during` it. It adds no summary row: the checkpoint is already stored. A stage 3 summary still produces a `summaries.session` run and a summary row as before. It is projected only where the session journals summaries.
- **Trace.** The trace of a turn shows a `summary` span for each `AiContextCompacted` record, next to the separator.
- **Not yet.** The `PostCompact` hook is emitted from the `summaries.session` operation event; no hook fires for an `AiContextCompacted` record yet.

### apply_checkpoints: when a checkpoint replaces turns

The option `apply_checkpoints` of `compaction.context` sets when stage 1 may bind a stored checkpoint. It has two values. The default is `on_threshold`.

| Value | Stage 1 binds a ready checkpoint |
|---|---|
| `on_threshold` (default) | only when the history is over the threshold. Until then the sent prefix stays byte-identical, so the prompt cache stays warm |
| `on_cadence` | at turn start, when the checkpoint covers at least 6 turns beyond `keep_recent_turns`, even if the history is under the threshold |

Rules of `on_cadence`:

- It binds at turn start only, never mid-turn.
- The count of covered turns is quantized in steps of 4 turns (the same step as the `window` strategy), so the prefix changes at most once per step.
- The checkpoint is applied through an `AiContextCompacted` record, like any stage 1 bind.
- A window-safety compaction (the size is over the hard limit of the window) is not affected: it binds a checkpoint mid-turn under both values.

| When | `on_threshold` | `on_cadence` |
|---|---|---|
| Turn start, under the threshold, checkpoint ready and covers 6 or more turns beyond `keep_recent_turns` | no change | bind |
| Turn start, under the threshold, checkpoint covers fewer | no change | no change |
| Turn start, over the threshold | bind | bind |
| Mid-turn, under the hard limit | no change | no change |
| Mid-turn, over the hard limit (window safety) | bind | bind |

The cost of `on_cadence` is one cold turn at each quantized boundary: see [CACHING.md](CACHING.md). The app shows the option in Settings > Sessions > Compaction.

## Configuration

| Where | What |
|---|---|
| `registryAgent(ctx, { compaction })` | on by default for our own loop; `false` off; `{ overRatio, over, keepRecentTurns, keepRecentBatches, counter }`. Ignored for a CLI harness. |
| `conversationGraph({ summarizeOver, summarizeOverRatio, keepRecentTurns, keepRecentBatches, counter })` | `summarizeOver: null` with no ratio: never |
| `new Summarize({ over, overRatio, keepRecentTurns, keepRecentBatches, counter, count, required })` | `count` replaces the whole size (the provider's count too) |
| session settings `operations.compaction` (operation `compaction.context`) | `options.over_ratio`, `summarize_over_tokens`, `keep_recent_turns`, `keep_recent_batches`, `prune_tool_outputs`, `apply_checkpoints` (`on_threshold` default or `on_cadence`), `window_tokens` and the history `strategy` (`window` or `summarize`). It holds no model and no prompt: the model, prompt and budget stay on `summaries.session`. Stored settings with these fields under `operations.summaries` (aspect or `session` operation) are still read when `operations.compaction` has no value; writes go to `operations.compaction` (`compactionFromLegacy`, `packages/agent/src/records/Settings.ts`) |
| `operations.summaries` | `enabled` (the compaction switch: compaction runs only while it is on) and `guidance` |
| `operations.summaries.operations.session` | the executors, prompt and budget of the summarising call. Its `enabled` is the compaction switch: it is independent of `operations.summaries.operations.turn.enabled` (per-turn summaries). The master `operations.summaries.enabled: false` still turns both off |
| the timeout of a summary | `SUMMARY_ATTEMPT_TIMEOUT_MS` (10 minutes, `agent/operations/RunOperation.ts`) for each attempt of the compaction summary and of the per-turn summary. Other operations keep 60 seconds. The model call itself can still be cut shorter by the provider's own read timeout (`connection.read_timeout`) |
| the `fake` provider | `contextTokens` and `outputTokens` set a scripted model's card |

## In the app

Settings > Sessions has nine views: General, Title, Decisions, Memory, Summaries, Compaction, Catalogue, Hooks, Archived (`features/operations/View.ts`). A header (`features/settings/SessionsHeader.tsx`) stays at the top while the page scrolls: the view switch with a YAML switch, then, on the settings views, a search box, the session type and its history. It is opaque and ends in a feather, not a border. Save is in a footer that stays at the bottom.

- **Compaction** holds the compaction section (the switch, `trigger_mode`, `trigger_ratio` as a percentage or `trigger_tokens`, `recent_tokens`, `long_turn_tokens`, `block_max_tokens`) and the model, token limit and prompt of `compaction.context`. **Summaries** shows `summaries.turn` (switch, model, token limit, prompt; no timing) and, folded below it, `summaries.commit` (the commit message of the Git panel). **Memory** holds the memory section.
- **Not read yet.** The loop still runs on the older settings in the table above. It does not read the new `compaction.context` options, its `enabled`, or its model and prompt. The plan is [specs/2026-12-28-compaction-for-every-session.md](specs/2026-12-28-compaction-for-every-session.md).
- **Search** filters the rows of every settings tab together (`SettingsSearchContext` in `Group.tsx`): a row stays when its label or description holds the text, a category whose title matches keeps all its rows, and a category with no row left is hidden. Escape clears it.

## In the chat

A compaction is one row of the turn, at the place where it happened, like a tool call.

| Moment | Event | Row |
|---|---|---|
| The summary call starts | agent event `operation.started` (observe) for `summaries.session`: `node`, `runId`, `operation`, `trigger` | "Compacting context", shimmering |
| The summary is stored | session event `turn.separator` with a `compacted` separator (`summaryMessageId`, `tokensBefore`, `tokensAfter`, `placement`) | "Context compacted · 367.1k → 17.9k tokens" |
| The summary fails or is skipped | `operation.failed` or `operation.skipped` of the same `node` | "Context compaction did not finish"; the stored `summary_failed` record (`message.appended` of a step message) then adds ": <reason>" |

`tokensBefore` is the size of the context before the summary and `tokensAfter` its size with the summary in place of what it covers (both measured by the summarize node in `decorate`). `placement` is `before` (no assistant work yet in the turn), `during` (mid-turn) or `after` (a manual compaction).

The row is a `compaction` part of the turn (`feed/Reducer.ts`) and is placed outside the work drawer (`Placement.Outside`), so a mid-turn compaction splits the drawer in two and stays visible when a drawer is closed. A stored turn finds the place from the `summaryMessageId` of the separator; a `during` separator without one (older data) goes before the final answer, a `before` one stays above the turn, and a manual compaction stays below it. A manual compaction (the `/compact` command or the Operations run) has no turn feed, so the app shows "Compacting context" from a client store (`features/chat/CompactingStore.ts`) while the call runs.

After a failed summary the node waits `RETRY_AFTER_MESSAGES` (6) new messages of the turn, then tries again; one answer in the wrong shape (`invalid_output`) is tried once more at once (`INVALID_OUTPUT_RETRIES`). The output allowance of the model takes at most half of the window share off the limit (`MAX_OUTPUT_DEDUCTION`), so a large allowance cannot make the limit tiny.

## Checkpoints (background summaries)

A checkpoint is an immutable `session_summaries` row that covers a list of turns (`coveredTurnIds`, cumulative; `throughTurnId` is the newest). A background producer can store them while the person works. It is **off by default**. The `Compact` node reads the rows (see [Stages](#stages-the-compact-node) and [apply_checkpoints](#apply_checkpoints-when-a-checkpoint-replaces-turns)); a row hides nothing until an `AiContextCompacted` record names it.

Three options on `summaries.session` turn it on. Each is a positive integer and none has a default:

| Option | A checkpoint is due when the turns no checkpoint covers hold at least this many |
|---|---|
| `every_turns` | turns |
| `every_messages` | messages |
| `every_tokens` | tokens (rough estimate) |

When a turn closes (`TurnClose.close`), `decideCheckpoint` compares the counters with the options: it skips when no option is set, nothing is uncovered, a job already runs for the timeline, or a turn is in flight. A due checkpoint is launched through the optional `SessionEnv.startCheckpoint`, which the host sets (`Host.startCheckpoint`: a timer after the unit has ended, skipped once the host is closed, then `runCheckpointJob` through `withEnv`); the close never waits for it. Where it is unset (a bare `SessionEnv`), nothing starts.

`runCheckpointJob` follows `runSessionOperationApart`: gather in a unit, make the summary with no unit held (chaining `<previous_summary>` from the newest checkpoint), then in a unit store one row (trigger `cadence`, revision = latest + 1) only if the newest turn of the timeline is still the one it started from. A moved head, a cancelled job or a failure drops the result: no row is written. `cancelCheckpoint` (in memory only) runs when a session is closed or archived, when a turn is abandoned, and when a new turn starts on the timeline. When the row is stored, the repository publishes `session.summary_stored` (`session_id`, `timeline_id`, `summary_id`, `revision`) in the same transaction; the app invalidates the `tree` queries on it. It journals no `AiSummarized` message, makes no operation run and never throws into the turn; a failure is logged. One job runs per session and timeline (`reduceCheckpointJob`: Idle, Running with the head id; duplicate and stale events change nothing).

## Settings: read fallback

`strategy` (`window` or `summarize`) and `window_tokens` moved from `summaries.session` to `compaction.context`. Stored settings stay readable: when `operations.compaction` has no value, the old fields under `operations.summaries` (aspect or `session` operation) are read (`compactionFromLegacy`). A write goes to `operations.compaction` only. The model, prompt and budget never moved.

## Not done

- **No `PostCompact` hook for `AiContextCompacted`.** The hook fires only from the `summaries.session` `operation.completed` event.

- **Provider differences.** Model vocabularies, framing and media accounting can differ from local counts.
  Provider usage remains authoritative for the request it describes.
- **Summary-of-summary drift.** A summary that covers an earlier summary summarises its text; each generation can lose detail.
  Nothing re-reads the covered originals. `keep` is the only control.
- **Quality checks.** Nothing verifies that a summary kept the facts, decisions and tool results it should; the scripted
  scenarios prove the plumbing, not a real model's summary.
- **Retry across turns.** A failed summary is tried once per turn; there is no backoff or circuit breaker across turns.
- **Integration test of the `SessionSummary` projection** through the sessions runtime (the repository and journal code exist and
  are unchanged; the registry-agent path does not write them).
- **Steering and continuations** inside a turn were reasoned about (the node runs inside the graph pass, over the context that
  pass has) but have no scenario of their own.
- **Images in the summary.** Files are counted at a flat price and are summarised as text mentions only.
