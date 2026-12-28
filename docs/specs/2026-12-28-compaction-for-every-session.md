Status: Approved for build (2026-12-28). Steps 1 to 7 are on dev; steps 8 and 9 (memories after every turn, history replayed to an external harness) are built on branch `compaction-b`. How it works: [COMPACTION.md](../COMPACTION.md). The text below is the plan; its code read is at dev `03fa797`.

# Compaction and turn summaries for every session

## Goal

- Every session that runs our loop compacts, with no configuration. This includes delegates.
- **Compaction** and **summarization** are two different things, with two nodes.
- A turn is never summarized twice, and its memories are never extracted twice.

## Terms

| Term | Meaning | When | Changes the model input |
|---|---|---|---|
| Turn summary | The summary of one long turn. It also extracts the memories that are not yet extracted | When compaction needs it |
| Compaction | One compact block that replaces old history | Before a model call, when the input is too large | Yes |
| Long turn | A turn whose messages and steps are over `long_turn_tokens` | | |

## Problem today

- Session `d7203e6c-d810-46e1-8aa3-5287b3974240` (delegate, `deepseek:deepseek-flash`) reached 1,053,477 tokens and failed. Its history was not reduced.
- The reason compaction failed is **not known**. The stored `AiSummaryFailed` record was not available to the review.
- Chat uses the `Summarize` node. Other paths use `Compact`. So `prune_tool_outputs` and `apply_checkpoints` do nothing in chat.
- Delegates take code defaults, not the parent's settings.
- `SubagentSource` ignores the session type's graph (`packages/sessions/src/services/SessionSubAgents.ts`). A `subagent` graph seed does not reach inline delegates.
- Compaction can return success and do nothing: nothing old, an empty in-turn span, a disabled operation, no executor, or a spent token cap.
- It keeps the last 3 tool batches by count. Large batches can fill the window.
- With a fixed reserve of 14,500 tokens, a 16k window gets a trigger of 1 token.

## Graph loop

```text
user message
     |
catalog check + memory recall
     |
     v
+-> SIZE CHECK ---- fits ------------------------+
|        | over the trigger                      |
|        v                                       |
|   SUMMARIZE LONG TURNS (in parallel)           |
|   summary + memories, only what is missing     |
|        v                                       |
|   COMPACT (one call -> compact block)          |
|        v                                       |
|   fits? -- no -> cut old tool results          |
|        |            +- still over hard limit -> STOP, clear error
|        | yes                                   |
|        v                                       |
|     GENERATE <---------------------------------+
        +- final answer -> exit guard -> memory extraction (every turn) -> end
|        +- tool calls -> approval -> run tools
+----------------------------------------+
```

The size check runs before **every** model call, also between tool batches.

Compaction is added in **one place that every path uses**: chat, other session types, registry agents, inline and catalog delegates, and `/compact`.

## The `Compact` state machine

```text
idle -> measuring -- fits --------------------------------> not_needed
            | over trigger
        planning -> summarizing_turns -> composing -> verifying -- fits --> compacted
                                                          | too large
                                                       pruning -> verifying (once)
```

| State | Work | Event | Next |
|---|---|---|---|
| `idle` | | `check_requested` | `measuring` |
| `measuring` | Count the input | under trigger / over trigger | `not_needed` / `planning` |
| `planning` | Select recent content, old turns, long turns, stored rows. No model call | plan ready / nothing old | `summarizing_turns` / `pruning` |
| `summarizing_turns` | Calls in parallel, with a limit. Each result is saved at once | all settled | `composing` |
| `composing` | Make the compact block. Split the input if it is too large for the model | made / first failure / second failure | `verifying` / `composing` / `pruning` |
| `verifying` | Count again | fits / too large, not pruned / too large, pruned | `compacted` / `pruning` / result below |
| `pruning` | Cut old tool results | done | `verifying` |
| any not final | | `cancel` | `cancelled` |

Result after pruning, if the input is still over the trigger:

| Input | Final state | Effect |
|---|---|---|
| Under the hard limit | `short` | Continue, show the reason. Try again after the input grows by a set amount |
| Over the hard limit | `failed` | Stop the turn with a clear error. Send nothing |

Rules:

- One discriminated union holds the state. `pruned` and the attempt number live in the state that needs them.
- A final state ignores late events.
- A skipped call (disabled, no executor, token cap) is a failure with a named reason. Nothing is skipped silently.
- One failed turn summary does not stop compaction. It then uses the first and last message of that turn.
- Turn summaries saved before a later failure or cancel stay saved.
- The newest item is always kept. If it alone is too large, cut its tool result. Keep each tool call with its result.

## What goes into the compact block

- The previous compact block, if there is one.
- For each old turn: the first and last message.
- For each old long turn: also its summary.
- The active memories of the compacted turns. The code copies them as data, newest first, up to a size limit. A model does not rewrite them.
- The user messages kept word for word: each once, newest first, at most a third of `block_max_tokens`. Never the running request, which stays in view.

After compaction the model sees: system prompt, compact block, recent content (kept by size), current request.

## Turn summaries and memories

One `summaries.turn` call returns `summary` and `memories`.

- The memories are **session memories**: same table, kinds, labels, screen, tombstones, `max_items`, embedding and resolution as today. There is no second fact store.
- If memory is off for the session, the call writes a summary only.
- **Every turn** runs `memory.extract` after the answer, short or long, on every harness. So a session that never compacts also learns from long turns. Compaction then asks for the summary only.
- Today's after-turn `summaries.turn` is removed. Turn summaries are made only when history does not fit: at compaction, or before history is sent to an external harness.

### Never twice

`session_turn_summaries` becomes one row per turn that records both kinds of work.

| Column | Meaning |
|---|---|
| `turn_id` | Unique key (today: `turn_id` + `timeline_id`) |
| `content` | The summary. Empty when only memories were extracted |
| `through_message_id` | Empty: the summary covers the whole turn. Set: a running turn, covered up to this message |
| `extracted` | None, up to a message, or the whole turn (same cursor rule) |
| `memory_ids` | The memories this turn produced |

- **Read:** one query, `WHERE turn_id IN (...)`, on the unique index.
- **Write:** one upsert. A cursor only moves forward. A whole-turn summary is never replaced. Summary and extraction columns update independently.
- A running turn: the next call gets the stored summary and only the new steps.
- `memory.extract` after the answer marks the turn as extracted. It reads only what is not yet extracted.
- If the after-turn job for a turn is still running, compaction asks for the summary only. It does not wait.
- Branches share turns, so they share rows. Forks copy the rows to the new turn ids. The copy points to the same memories.
- Search selects summaries by the turns of a timeline, not by the row's `timeline_id`. Rows with empty `content` are not searched or embedded.
- Schema version 2 to 3, on SQLite, libSQL and Postgres. Keep the newest row for each turn.
- Add an index on `session_memories (session_id, source_turn_id)`.

### The compact block is also reused

- Store it in the existing checkpoint table (`session_summaries`), with the covered turns and, for a running turn, the last covered message.
- A new branch can use a block whose covered turns are all on its timeline.
- The session history gives `Compact` the turn boundaries. Today it has only a flat message list.

## Triggers and settings

`reply` = the reply allowance, at most 50% of `ratio x window`. `reserve` = the smaller of 14,500 and 10% of the window. `hard_limit` = `window - reply - reserve`.

| `trigger_mode` | Compacts when the input is over |
|---|---|
| `window` (default) | `ratio x window - reply - reserve` |
| `every_tokens` | the smaller of `trigger_tokens` and `hard_limit` |

- `window` is the model's input limit.
- In `window` mode, the trigger is never under 25% of the window. `every_tokens` mode has no minimum.
- If input plus the requested reply is over the window, lower the reply limit of that call.
- The settings are read from the session tree at run time, so a delegate uses the parent's settings, existing delegates too.

| Setting | Default |
|---|---|
| `enabled` | on. Only this turns compaction off |
| `trigger_mode` | `window` |
| `trigger_ratio` | 0.95 |
| `trigger_tokens` | empty; required for `every_tokens` |
| `recent_tokens`, `long_turn_tokens`, `block_max_tokens` | set from tests |
| Model and prompt | one for compaction, one for turn summaries |

Settings that leave no free space after compaction are rejected (`recent_tokens + block_max_tokens` close to the trigger).

**Removed:** `keep_recent_turns`, `keep_recent_batches`, `summarize_over_tokens`, `apply_checkpoints`, `prune_tool_outputs`, `strategy`, the `every_turns` / `every_messages` / `every_tokens` checkpoint options, the `Summarize` node, background checkpoints.

Changes that follow from the removals:

- The `evaluation` type uses the `window` history strategy (32,000 tokens) today. It changes to `every_tokens` 32,000.
- Stored settings with the old names need a migration (`LegacyConfig.ts`). A stored `summarize_over_tokens` becomes `every_tokens`.
- `CHAT.supersedes` in `Seed.ts` must list today's chat seed.
- `harness/cli/Prompt.ts` uses the same budget function for replay. It must follow the new one.

## UI

| Area | Change | Where |
|---|---|---|
| Settings, compaction | Mode, ratio or tokens, sizes, model. Remove the old rows | `features/settings/SettingsSections.tsx`, `Settings.ts` |
| Settings, summaries | Turn summary only; no timing option | `features/operations/Catalogue.ts`, `Hooks.ts`, `ViewScopes.ts` |
| Chat progress | "Summarizing 3 turns", then "Compacting" | `feed/Reducer.ts` |
| Chat separator | Tokens before and after, failure reason (the live view has none today) | `feed/Reducer.ts`, `apps/agent-harness-api/src/Adapters.ts` |
| Memory | Memories from a turn summary show like other extracted memories | existing `memory_extracted` view |
| Context meter | Show the trigger point | |
| `/compact`, demo data | Use the compaction operation | `plugins/commands/src/Turns.ts`, `demo/Commands.ts`, `demo/Operations.ts` |

## External harnesses and harness switches

An external harness gets its history from our store on a new session. When that history does not fit:

1. Keep the newest content as it is.
2. Reuse the stored compact block and turn summaries.
3. Summarize older long turns that have no summary, oldest first, only as many as needed.
4. Give older short turns to compaction as their first and last message.

A switch of harness needs no model call when the history fits. No turn is summarized or extracted twice.

## Build order

Each step is one vertical slice with its tests and docs.

1. The one entry point: every path gets the same `Compact`, delegates included. First find that point.
2. The state machine, the two trigger modes, the scaled reserve and recent content by size.
3. Turn boundaries, the new summary row, the schema change and fork copies.
4. Turn summary with memories, and the extraction cursor.
5. Compact block reuse, and `/compact`.
6. Settings, migration, removals and UI.
7. Live tests.
8. Extract memories after every turn: remove the long-turn skip in `unextractedMessages` and in the fact extraction node. Check how one very long turn fits the extraction model.
9. History sent to an external harness: when it does not fit, compact it with the same `Compact` code instead of dropping the oldest messages.

## Tests

Offline, with scripted models: each state transition in one table; the trigger table for window sizes 16k to 1M; never-twice cases (branch, fork, running turn, running after-turn job); memory off; tombstoned memory not restored.

Live, with mock agents on real Haiku 5.5 (Bedrock, `apex-dev` profile only) and a declared 16k window:

- Real Haiku accepts more than 16k, so the test fails any call whose reported input is over 16k.
- Short system prompt, few tools.
- `window` 0.95 gives a trigger of 11,600 (reply 2,000, reserve 1,600). `every_tokens` 8,000. Recent 3,000, block 1,500, long turn 2,000.
- Cases: long tool loop, many turns, one very large result, failed summary, failed compaction, cancel, delegate, branch, fork, `/compact`.
- Check that the agent still knows facts from before compaction, and that each turn has one summary call.

Update `docs/COMPACTION.md`, `docs/CONFIGURATION.md`, `docs/MEMORY.md`, `docs/AGENT_LOOP.md` and `docs/AGENT_SESSIONS.md`.

## Out of scope

- The DeepSeek "too long" error is not classified as a context overflow. So there is no shrink and retry. This stays a separate change.
- Compaction inside an external harness (Claude Code, Codex, ACP). The harness compacts its own session. We do not change that.

## Decisions

1. Every turn extracts memories after the answer, on every harness. Summaries are made only when needed.
2. A session with memory off (delegates today) gets a summary and no memories.
