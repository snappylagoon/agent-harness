# Compaction: keeping a conversation inside its model's window

What exists, the rules it follows, how to configure it, and what is not done. The plan is
[specs/2026-12-28-compaction-for-every-session.md](specs/2026-12-28-compaction-for-every-session.md).
Two operations make text: `summaries.turn` (one summary for each long turn) and `compaction.context` (the compact block).
The code is the `Compact` node (`packages/agent/src/default/nodes/Compact.ts`) and the pass it runs
(`packages/agent/src/default/compaction/Pass.ts`). The tests are `tests/agent/Compact*.test.ts`,
`tests/sessions/CompactionDelegates.test.ts` and `tests/bdd/plugins/FullLoop/Compaction*.feature`.
The live test is `bun run test:compaction-live`.

## What it is

A conversation that grows past its model's context window is refused by the provider. Compaction puts a **compact block** in
place of the earlier content **in what the model is sent**. It never changes the transcript: the block is appended as a `user`
message plus an `AiSummarized` record that names the messages it `covers`.

`defaultGraph()` has one `Compact` node in front of every model call. So every run of our loop uses it: chat, other session
types, registry agents, inline delegates, catalog delegates and `/compact`. An external harness compacts its own session;
the history we replay into a new one goes through the same pass (see [External harnesses](#external-harnesses)).
The settings are read at run time. A child session uses the compaction settings of its parent, unless it sets its own.

## When it starts

`compactionLimits` (`compaction/Budget.ts`) gives the trigger and the hard limit from the model's input limit (200,000 when
the model has none).

| `trigger_mode` | Trigger |
|---|---|
| `window` (default) | `trigger_ratio` (0.95) of the window, less the reply and a reserve. At least a quarter of the window |
| `every_tokens` | `trigger_tokens`, at most the hard limit |

The input size is the provider's last count plus a local count of what was added. After a compaction record it is a local count
of the whole input. The hard limit is the window less the reply and the reserve.

A local count is scaled by the **token factor** (`aiAgentContextTokenFactor`, `records/Context.ts`): how many tokens the
provider reported for one locally counted token. The local tokenizer (`o200k_base`) is not the one of every model: Claude
Haiku 5.5 counted 1.6 times (prose) to 2.8 times (word lists) more. The factor comes from the newest two calls with nothing
compacted between them, so the fixed overhead of a request cancels. Without such a pair it comes from one call of at least
2,000 local tokens. It is between 1 and 3, and 1 before the provider reported anything. All sizes of this page are provider
tokens.

## What one pass does

The states are in `compaction/Machine.ts`.

1. **A stored block first.** When a stored block covers more than the context does, it is applied with no model call.
2. **Plan** (`compaction/Plan.ts`). Recent content stays, by size (`recent_tokens`). The newest item always stays. The request
   of the running turn stays. A tool call is never separated from its result. The kept sizes are made smaller when the trigger
   is small: `recent_tokens` and `block_max_tokens` together take at most 75% of the trigger.
3. **Turn summaries.** Each old turn over `long_turn_tokens` gets one, at most 4 calls at a time. Each one is stored at once.
   A turn that has a summary is not summarised again. A running turn that is compacted again sends its stored summary and only
   the new steps. The call reads each tool result up to the model's input limit in characters, shared by all results, from
   2,000 to 16,000 characters each. A memory that names no source message gets one correction and is then dropped; the
   summary is kept. A turn that is too large for the model of the call is read in parts, cut between messages. Each later
   part updates the summary of the parts before it.
4. **The block.** `compactBlock` reads the previous block and, for each old turn, its first message, its summary and its last
   message. The active memories of those turns are copied into the block as data. A failed call gets one second attempt.
   The user messages kept word for word take at most a third of `block_max_tokens`, newest first. Each is kept once. The
   request of the running turn is not kept: it is in the input already.
5. **Prune.** When the result is still over the trigger, old tool results are cut. Then the newest tool result is cut, when it
   alone is too large. Only what is sent changes.

## Outcomes

| Outcome | When | What happens |
|---|---|---|
| `compacted` | the input is at or under the trigger | the turn goes on |
| `short` | over the trigger, under the hard limit | the turn goes on. The next pass waits until the new content is a tenth of the trigger |
| `failed` | over the hard limit | the turn fails with `context_window_exceeded`. Nothing is sent |
| cancelled | the turn is cancelled | the turn ends as cancelled |

A turn summary that fails does not stop the pass: the block uses the first and last message of that turn. A failed pass records
the reason in an `AiSummaryFailed` record (`disabled`, `no_executor`, `token_cap`, `call_failed` or `still_too_large`).

When input plus reply is over a combined window, the node `generate` lowers the reply limit of that call.

## Stored blocks

A session stores the block in `session_summaries`, with the turns it covers and, for a running turn, the last covered message.
Later turns, a branch and a fork apply it with no model call. The turn summaries are in `session_turn_summaries`, one row for
each turn. A run with no session (`conversationGraph()` alone) keeps both in its records only.

## Records, chat, hooks and trace

- **Records.** `AiContextCompacted` holds `tokensBefore`, `tokensAfter`, `outcome`, `failureReason`, the applied block and the
  tool results that were cut. `AiSummarized` holds the block.
- **Separator.** `projectCompaction` (`packages/sessions/src/JournalProjection.ts`) adds a `compacted` separator to the turn, for
  automatic and manual compaction.
- **Hooks.** `PreCompact` fires before the first model call of a pass. `PostCompact` fires when a block was made.
- **Trace.** A pass that made a block is the `compaction.context` run. A pass that only applied a stored block or cut results
  has its own `summary` step.

## `/compact`

`sessions.operations.run` with `compaction.context` compacts now, whatever the size. Only the newest item stays. Nothing is cut.

## Configuration

| Where | What |
|---|---|
| `operations.compaction.enabled` | the switch of automatic compaction. On by default |
| `operations.compaction.operations.context.options` | `trigger_mode`, `trigger_ratio`, `trigger_tokens`, `recent_tokens` (8000), `long_turn_tokens` (8000), `block_max_tokens` (4000) |
| `operations.compaction.operations.context` | the executors, prompt and token budget of the block call |
| `operations.summaries.operations.turn` | the executors, prompt and budget of the turn summary |
| `registryAgent(ctx, { compaction: false })` | switches it off for that agent |
| the timeout of a summary call | `SUMMARY_ATTEMPT_TIMEOUT_MS` (10 minutes, `agent/operations/RunOperation.ts`) for each attempt |

The schema still accepts the older options (`over_ratio`, `summarize_over_tokens`, `keep_recent_turns`, `keep_recent_batches`,
`prune_tool_outputs`, `apply_checkpoints`). The node does not read them.

## External harnesses

An external harness runs its own loop and manages compaction. When the host opens a new harness session, `conversationPrompt`
packages the instructions, eligible prior messages, recalled memory, and the current request.

- The conversation in that prompt is **what a model would be shown** (`aiAgentContextSentMessages`): a summary our own loop wrote
  in an earlier turn stands in for the messages it covers. Before this audit it was the raw transcript, so a session that moved
  from our loop to a CLI sent the covered messages **and** the summary (the earlier conversation twice).
- Only what was **said** is replayed (user and assistant text), not tool traffic. Stored text attachments in those messages are
  inlined as labelled text (and their attachment link becomes the label); a file that cannot be read keeps its link with a
  short note instead of failing the turn.
- History that fits is replayed whole, with no model call. It fits when the whole prompt is at or under the trigger of the
  harness's model (`compactionLimits`, with the model's limits; 200,000 when they are unknown). A character limit of the
  harness (Codex) lowers that trigger.
- History that does not fit is compacted first (`harness/cli/Replay.ts`, the same pass as the loop's): a stored compact
  block and the stored turn summaries are used again; the newest content stays, up to three quarters of the trigger less
  the block and the rest of the prompt; long turns that leave and have no summary get one, oldest first; short turns go in
  as their first and last message. The turn gets the same records and "Context compacted" row as in our loop. Summaries,
  memories and the block are stored, so a later switch of harness, or a turn in our loop, does not pay for a turn twice.
- What still cannot go under the hard limit (a failed call, or one huge message), and everything with compaction off, is
  dropped oldest first with a note. A compact block is kept before any other message.
- Instructions, skills, recalled memory, notes and the current request take precedence.
- Codex and ACP sessions that resume a native conversation use the history already held by the harness. The host replays earlier chat
  when it starts a new native conversation.
- A session that switches harness between turns is therefore consistent: the transcript is ours and whole; each harness is shown
  the part it needs.

## In the app

Settings > Sessions has nine views: General, Title, Decisions, Memory, Summaries, Compaction, Catalogue, Hooks, Archived (`features/operations/View.ts`). A header (`features/settings/SessionsHeader.tsx`) stays at the top while the page scrolls: the view switch with a YAML switch, then, on the settings views, a search box, the session type and its history. It is opaque and ends in a feather, not a border. Save is in a footer that stays at the bottom.

- **Compaction** holds the compaction section (the switch, `trigger_mode`, `trigger_ratio` as a percentage or `trigger_tokens`, `recent_tokens`, `long_turn_tokens`, `block_max_tokens`) and the model, token limit and prompt of `compaction.context`. **Summaries** shows `summaries.turn` (switch, model, token limit, prompt; no timing) and, folded below it, `summaries.commit` (the commit message of the Git panel). **Memory** holds the memory section.
- **Search** filters the rows of every settings tab together (`SettingsSearchContext` in `Group.tsx`): a row stays when its label or description holds the text, a category whose title matches keeps all its rows, and a category with no row left is hidden. Escape clears it.

## In the chat

A compaction is one row of the turn. While turn summaries run, the status reads "Summarizing N turns" (`operation.started` of
`summaries.turn` with `count`). Then it reads "Compacting context" (`compaction.context`). The stored separator then shows
"Context compacted" with the tokens before and after. The row is a `compaction` part of the turn (`feed/Reducer.ts`). When a compaction fails, the row adds the reason, live and after a reload.

## Checkpoints (background summaries)

A checkpoint is an immutable `session_summaries` row that covers a list of turns (`coveredTurnIds`, cumulative; `throughTurnId` is the newest). A background producer can store them while the person works. It is **off by default**. The `Compact` node reads the rows (see [Stored blocks](#stored-blocks)); a row hides nothing until an `AiContextCompacted` record names it.

Three options on `summaries.session` turn it on. Each is a positive integer and none has a default:

| Option | A checkpoint is due when the turns no checkpoint covers hold at least this many |
|---|---|
| `every_turns` | turns |
| `every_messages` | messages |
| `every_tokens` | tokens (rough estimate) |

When a turn closes (`TurnClose.close`), `decideCheckpoint` compares the counters with the options: it skips when no option is set, nothing is uncovered, a job already runs for the timeline, or a turn is in flight. A due checkpoint is launched through the optional `SessionEnv.startCheckpoint`, which the host sets (`Host.startCheckpoint`: a timer after the unit has ended, skipped once the host is closed, then `runCheckpointJob` through `withEnv`); the close never waits for it. Where it is unset (a bare `SessionEnv`), nothing starts.

`runCheckpointJob` follows `runSessionOperationApart`: gather in a unit, make the summary with no unit held (chaining `<previous_summary>` from the newest checkpoint), then in a unit store one row (trigger `cadence`, revision = latest + 1) only if the newest turn of the timeline is still the one it started from. A moved head, a cancelled job or a failure drops the result: no row is written. `cancelCheckpoint` (in memory only) runs when a session is closed or archived, when a turn is abandoned, and when a new turn starts on the timeline. When the row is stored, the repository publishes `session.summary_stored` (`session_id`, `timeline_id`, `summary_id`, `revision`) in the same transaction; the app invalidates the `tree` queries on it. It journals no `AiSummarized` message, makes no operation run and never throws into the turn; a failure is logged. One job runs per session and timeline (`reduceCheckpointJob`: Idle, Running with the head id; duplicate and stale events change nothing).

## Not done

- **Delegates with no session.** A delegate that runs in memory (`AgentAssignments`) does not take its parent's compaction settings.
- **Provider differences.** The local count can differ from the provider's count.
- **Summary of a summary.** Each block reads the previous block, so detail can be lost.
- **Quality checks.** Nothing verifies that a block kept the facts it should.
