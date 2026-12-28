# Turn cost breakdown

Status: Built 2026-12-28 (how it works: [PRICING.md](../PRICING.md#a-turns-total), [APP.md](../APP.md)). Not benchmarked; no model-facing text changed. Not run with a real provider or embedder.

## Request

Every turn's total shows all the model spend the turn caused, with a category for each part: summarization, memory extraction, compaction and embeddings (first and last message, turn summaries, memory facts).

## Categories

`UsageCategory` and `EmbeddingPart` are wire enums (`protocol/src/UsageCategory.ts`). `usageSourceOf(purpose)` (`core/src/UsageCategory.ts`) maps every ledger purpose to one category; `tests/sessions/UsageCategory.test.ts` names every operation.

| Category | Purposes |
|---|---|
| `model` | `turn`, `repair`, `route` |
| `compaction` | `compaction.*`, `summaries.session` |
| `turn_summary` | `summaries.turn` |
| `memory` | `memory.*` |
| `embeddings` | `embedding_message`, `embedding_summary`, `embedding_memory`, `embedding_query`, `memory_embedding` |
| `other` | every other operation (title, catalogue, permission, decisions, commit message) |

## Which turn pays

| Spend | Turn |
|---|---|
| Compaction and the turn summaries it starts | the turn that triggered the compaction |
| Manual `/compact` | the head turn |
| Extraction after the turn | that turn |
| Embedding of a turn's first or last message | that turn |
| Embedding of a turn summary | the summarized turn |
| Embedding of a memory fact, and its resolution | the fact's source turn |
| Embedding of a search query | the running turn |

One embed call that covers several turns is apportioned by the length of what each sent. Tokens, units, provider cost and price each add up exactly to the call.

Tenant level (no turn): file text, a search made outside a turn (not recorded at all, as before), probes, and content of a turn a branch copied.

## When the total moves

| Turn state | A row is added | What happens |
|---|---|---|
| not ended | any | the close sums every row |
| ended | the turn's own call | not possible |
| ended | any other | the turn row is locked, re-summed, saved, and `turn.usage_changed` is published in the same transaction |
| any | a duplicate `(turnId, messageId)` | nothing |

## The total

- `costUsd` is the sum of every priced row. It is null only while one of the turn's own (`model`) calls has no price.
- `unpricedMessages` counts every call with no price.
- A turn's token fields hold its own calls only. Operation tokens, which were mixed in before, are in the breakdown.

## Effect on limits and reports

- The session limit `maxCostUsd`, `sessions.usage` and `usage.report` by turn now include background calls and embeddings.
- The session limit `maxTotalTokens` and their token counts no longer include operation tokens.
- A turn whose own calls are unpriced still has a null total, so limits and reports do not count its background calls.
- `usage.report` by `aspect` or `operation` now includes `memory.resolve` runs that have a source turn. It does not list embeddings.
- The agent loop's own budget is not changed.
- The self-edit cost proof ignores unpriced embedding rows. Any other unpriced row still refuses it.

## Inspect

`sessions.inspect` gives each turn the total and category lines of `turns.calls` (one function, `turnCostBreakdown`). Its `steps` are the turn's own model calls; every other ledger row is in `otherCalls`, with the embeddings of one source and model as one row. The per-model table counts both. The trace explorer screen (`screens/traces`) is unchanged: it shows the stored turn total, with no category lines.

## Old data

Rows already stored with a turn id appear in the breakdown. Embedding rows written before this under no session have no owner and cannot be attributed. A turn's stored total is not rewritten until a new row reaches it.

## Limits

- A search query embedded for a tool call that runs outside the turn's async context (an external harness that calls back over HTTP) is not recorded.
- A process that stops during the loop loses the query rows it had collected.
- A call that the provider bills and the caller then repeats (a crash between the usage commit and the vector write) is charged twice, because it was billed twice.
