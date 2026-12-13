# Context accounting: why the meter and the header disagreed (2026-12-03)

Status: built (branch `feature/context-accounting`). The engine records the composition of every model call, one record answers the meter, the header, the turn options and the usage screens, and the numbers are shown by component with their cost. How it works now is in [../../HOST.md](../../HOST.md) (context measure and usage), [../../APP.md](../../APP.md) (the meter and the header) and [../PROTOCOL_CATALOGUE.md](../PROTOCOL_CATALOGUE.md) (`sessions.context.measure`, `sessions.usage`, `turns.calls`). What could not be checked: a real provider's reported usage (Bedrock) and a priced model end to end in the live app; both are covered by unit tests with a priced offering and the fake model.

## The report

In the desktop chat the composer's meter said "Context window used ~124 / 1M tokens (0%): System prompts ~0, User messages ~23, Assistant messages ~101, Tool calls ~0, Tool results ~0 ... the system prompt and the tool definitions are not stored with them, so they count for nothing here", while the session header said "4 turns, 139 tokens, $0". The user's requirements: one token count everywhere, everything that goes into the model counted and costed, and each component visible with its tokens and cost.

## Where each number came from (before the change)

| Where | Source | What it is |
|---|---|---|
| The meter (`features/chat/ContextMeter.tsx`) | `sessions.context.measure` -> `measureSessionContext` (`packages/sessions/src/services/SessionContext.ts`) | The `context` of the last `model.requested` event found in the **trace store** (optional) of the latest 5 turns; else the stored transcript. Split: core's rough estimate. Total: the provider's count of that request when the trace also had its `model.generated`. |
| The header (`features/cost/SessionCost.tsx`) | `sessions.usage` -> `turns.usage(sessionId)` | The **sum over the turns** of `input_tokens + output_tokens` columns of `session_turns`, which close from the run's total spend: every model call of every turn, each re-counting the whole context. Cost: the sum of `session_turns.cost_usd`. |
| The turn options popover (`MessageActions.tsx`) | the turn view of the feed (`inputTokens`, `outputTokens`, `costUsd`) | That turn's own spend. |
| The models screen, usage report | `usage.report` -> `turns.usageReport` | The same turn columns, grouped. |

So the header and the meter were **different quantities with the same word, "tokens"**: the header is what was billed over the whole session (a sum that grows with every call), the meter is what the next request would carry (a size that grows slowly). They could never agree, and nothing said which was which.

## Why the meter had system 0 and tools 0

The meter fell back to `source: "transcript"`: no trace store was mounted for the session (the trace store is optional, the sidecar mounts it only with a trace directory, and a session made before it was mounted has no trace), so there was no `model.requested` to read. The stored transcript holds messages only: the system prompt, the skills and the tool definitions are assembled per request and were never stored, so they were counted as `0`, and the card printed "~0 (0%)" as if it were a measure. A zero for a part nobody measured is the defect: it should have said "not recorded".

## Why the header said `$0`

`sessions.usage` summed `session_turns.cost_usd`, treating `null` (unpriced) as zero, and returned `cost_usd: "0"`. The fake model has no price, so every turn is unpriced (`unpriced_turns` 4 in `usage.report`) but the header printed `$0`: a silent zero, against the rule that an unpriced call is never `$0`. For a real priced offering the cost is the usage times the price (docs/PRICING.md); that path was already right.

## What the engine recorded per call, and what it did not

| Record | Holds | Gap |
|---|---|---|
| `model.requested` event | the full `AiContext` (system, messages, tools) | reaches only a trace store, if mounted; not stored relationally (`applied events` keep kind and seq only) |
| `model.generated` event | usage: input, output, cache read, cache write | same |
| `session_message_usage` (+ `session_usage_items`) | per generated message: the four token counts, cost, model, purpose, step | **nothing about what the request was made of** |
| `session_turns` | the run's totals and cost | sums only |

## Reproduction (compiled sidecar, `fake:scripted`, four turns; before the change)

Spawned with the app env, a launch token and stdin kept open; 4 turns of one session.

```
sessions.usage    {"turns":4,"tokens":12,"costUsd":"0"}
usage.report      {"rows":[{"turns":4,"inputTokens":4,"outputTokens":8,"costUsd":"0","unpricedTurns":4}]}
context.measure   (no trace dir)   source "transcript", totalTokens 138, system 0, toolDefinitions 0, user 30, assistant 108
context.measure   (trace dir)      source "last_request", totalTokens 1 (reported), by_kind estimated 1131: toolDefinitions 1020
```

The fake model reports 1 input and 2 output tokens per call. Header 12 tokens, meter 138 (transcript) or 1 reported over an estimated 1131 (trace): three numbers for one session, `$0` for an unpriced model, and no way to tell why.

After the change (same session shape):

```
sessions.usage    {"turns":4,"tokens":12,"inputTokens":4,"outputTokens":8,...,"costUsd":"0","unpricedTurns":4}
context.measure   source "last_request" (no trace dir), totalTokens 1, reported true, estimatedTokens 1129,
                  components: tool_definition ask_user_question, current_time, list_files, read_file, write_file, http_get, user, assistant
turns.calls       one call: input 1, output 2, context.request_tokens 1 (the same record)
```

The meter's number is the last call's input (1) and the header says "Context now 1 ... Used in total 12 tokens over 4 turns, not priced". The fake reports one token a call, so the scaled split is degenerate; the estimates are kept beside it (`estimated_tokens`) and the card says the split is scaled.

## The design

Two quantities, named in code and docs, each from one stored record:

1. **Context size now**: the input tokens of the timeline's last model call of a turn: the provider's count (`input_tokens` plus cache read and write) when it gave one, else the estimate. What the next request is expected to carry. `sessions.context.measure`.
2. **Tokens used**: the sum over every call of its input and output tokens (cache tokens counted apart): what was billed. `sessions.usage` (`tokens`), equal to the sum of the `usage.report` rows and of the calls of `turns.calls`.

What is stored, and where:

- The engine computes the composition of every request at the point it builds it: `roughContextComponents` (`packages/core/src/ContextComposition.ts`) names each part (system prompt, each skill by name, the harness instructions, the recalled memory, each tool definition, user and assistant messages, each tool's calls and results, files). `callModel` and the harness `Drive` put it on `model.requested` as `composition`. The system text is assembled from named pieces (`aiAgentContextSystemParts`), so skills and instructions keep their names.
- The session journal keeps the composition from `model.requested` and, at `model.generated`, stores it with the usage as one row of **`session_message_context`** (`SessionMessageContext`): the components with `tokens` (the estimate scaled to the provider's count by largest remainder, so they add up to it exactly), `estimatedTokens` (raw), `costUsd` (the call's input cost shared by those tokens; `output_cost_usd` apart, so parts plus output are the call's cost), and `reported`. It is a table of its own, not a column, because `createSchema` adds missing tables to an existing store but never columns; an old database keeps working and gets the table on start. It does not depend on the trace store.
- A session with no stored composition (made before this) falls back to the stored messages, labelled `source: "transcript"`, with `not_recorded: ["system", "skill", "tool_definition"]`; the card shows "not recorded", never `0`.

Decisions:

- The trace store lookback is gone from the meter: one source, so no two answers. Old sessions use the transcript.
- `sessions.usage` gains the four token counts and `unpriced_turns`; the header says "not priced" when all turns are unpriced and "+ N not priced" when some are.
- A new method `turns.calls` (one extra method, 82 in all) lists a turn's model calls with their composition: the turn options show the calls and tokens.
- Cache tokens are counted apart in "used" (the cost screen has always done so) and inside "context now" (they are part of the request).
- Components are named by kind and name (a tool's definition, calls and results are three components under one name), so the card can expand a group.
