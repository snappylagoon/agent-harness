# Turn cost breakdown

Status: Built 2026-12-28 (how it works: [PRICING.md](../PRICING.md#a-turns-total), [APP.md](../APP.md)). Not benchmarked; no model-facing text changed. Not run with a real provider or embedder.

## Request

Every turn's total shows all the model spend the turn caused, with a category for each part: summarization, memory extraction, compaction and embeddings (first and last message, turn summaries, memory facts).

## Categories

`UsageCategory`, `UsagePart` and `UsageCallKind` are wire enums (`protocol/src/UsageCategory.ts`). `usageSourceOf(purpose)` (`core/src/UsageCategory.ts`) maps every ledger purpose to one category; `tests/sessions/UsageCategory.test.ts` names every operation.

| Category | Purposes |
|---|---|
| `model` | `turn`, `repair`, `route` |
| `context` | part `memory_recall`: `memory.recall`, `recall_query`; part `tool_selection`: `catalogue.select` |
| `compaction` | `compaction.*`, `summaries.session` |
| `turn_summary` | `summaries.turn` |
| `memory` | learning: `memory.extract`, `memory.resolve` |
| `embeddings` | `embedding_message`, `embedding_summary`, `embedding_memory`, `embedding_query`, `memory_embedding` |
| `other` | every other operation (title, permission, decisions, commit message) |

## Context preparation

Every call made before a model call to build its context.

| Step | Calls | Category and part |
|---|---|---|
| Memory recall: search | query embedding (purpose `recall_query`) | `context`, `memory_recall` |
| Memory recall: judge | rerank, chat | `context`, `memory_recall` |
| Skill and tool selection (`catalogue.select`) | rerank, chat | `context`, `tool_selection` |
| Compaction, and the turn summaries it starts | chat | `compaction`, `turn_summary` |
| A search tool the model calls (memory, session history) | query embedding | `embeddings`, `queries` |

These make no model call: the facts already in context, the skill and MCP server lists, file and reference resolution, the `user_prompt_submit` and
`instructions_loaded` hooks (functions of a plugin), and the separators. A hook or an agent memory store (`IAiMemoryStore`) that a plugin writes may call
a model with its own client: the ledger does not see that call. The decision executor does not run recall or selection, and no embedding executor exists
for them.

The call kind is the endpoint of the operation attempt. Inspect shows it per call.

### Price of a call beside the turn's own

A reranker bills by search unit, so the cost the provider reports is its price. With no reported cost, its tokens are priced from the catalogue. With
neither, it is "not priced", or zero for a free offering. Other operation calls and query embeddings take the provider's cost only when the catalogue
gives none or zero.

The provider's reported cost stays with a structured operation call: the add-up of repair attempts, of an input read in parts (long-turn extraction and
turn summary) and of a compact block made in several calls keeps it. When only some of those calls report a cost, the sum is not used and the catalogue
prices the tokens. History compaction for an external harness records its calls as operation runs, so they are `compaction`, `turn_summary` and `memory`.

## Which turn pays

| Spend | Turn |
|---|---|
| Compaction and the turn summaries it starts | the turn that triggered the compaction |
| Manual `/compact`: each model call, recorded as it completes, also in a pass that then fails | the head turn |
| Extraction after the turn | that turn |
| Embedding of a turn's first or last message | that turn |
| Embedding of a turn summary | the summarized turn |
| Embedding of a memory fact, and its resolution | the fact's source turn |
| Context preparation, embedding of a search query | the running turn |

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
- The self-edit cost proof ignores unpriced embedding rows, recall's included. Any other unpriced row still refuses it.

## Inspect

`sessions.inspect` gives each turn the total and category lines of `turns.calls` (one function, `turnCostBreakdown`). Its `steps` are the turn's own model calls; every other ledger row is in `otherCalls`, with the embeddings of one source and model as one row, and each with its call kind. The per-model table counts both. The trace explorer screen (`screens/traces`) is unchanged: it shows the stored turn total, with no category lines.

## Old data

Rows already stored with a turn id appear in the breakdown. Embedding rows written before this under no session have no owner and cannot be attributed. A turn's stored total is not rewritten until a new row reaches it.

## Limits

- A search query embedded for a tool call that runs outside the turn's async context (an external harness that calls back over HTTP) is not recorded.
- A process that stops during the loop loses the search tool query rows it had collected. Recall's query is written before the loop.
- A call that the provider bills and the caller then repeats (a crash between the usage commit and the vector write) is charged twice, because it was billed twice.
