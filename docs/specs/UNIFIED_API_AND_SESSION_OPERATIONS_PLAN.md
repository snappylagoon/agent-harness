# Unified API shape and session operations: OpenRouter's spec as the model API, one entity for the six session aspects

Status: proposal; P0 built (the spec package `packages/openrouter`: vendored spec, generated schemas, [OPENROUTER_API.md](../OPENROUTER_API.md)); P1a (step s2: the operations table in `core/src/operations/Names.ts`, the one `operations.<aspect>` settings shape, the defaults, the prompt ids `op_<aspect>_<operation>`, `memory.resolve` moved out of `embedding.judge`, the `graph.*` operation keys removed) was built on `feature/unified-api-operations` and is described in docs/CONFIGURATION.md ("Operations"); P1b (step s3: `runOperation` with the executor chain, the run and attempt records `session_operation_runs` and `session_operation_attempts`, the one `operation.completed/failed/skipped` event replacing the six old ones, `title_run_id` replacing `title_by`, the usage ledger keyed by operation id, projections written from the run, the permission check on `runOperation`) is built and described in docs/AGENT_SESSIONS.md ("The run record"), docs/AGENT_LOOP.md and docs/COMPACTION.md; the chain runs on the `chat` endpoint only; the methods (`operations.catalogue`, `sessions.operations.list/get/run`), the CLI and SDK and the app's Sessions page with its General and Operations views (one card per aspect from the catalogue: enabled, executor chain, prompts, budget, typed options, per-operation overrides and a run history panel; the view is kept in the address `?tab=types&view=operations`; described in docs/APP.md) are built in step s4 (the live checks in the app are pending); P2 part built: the converters for Ollama, OpenAI and OpenRouter, Anthropic, Gemini and Bedrock Converse (the Bedrock request bytes held by golden fixtures), the registry by protocol, and the Ollama and Bedrock bindings over them (request, stream and errors; 1-hour cache writes read off the raw usage), and `resolveRoutes` (card id or address, `provider.only/order/ignore/allow_fallbacks`, `models` fallback) in `models/Route.ts` ([CONVERTERS.md](../CONVERTERS.md)); P2 step s7 built (2026-12-08): `IAiBinding` takes a `ChatRequest` and a route and answers in the chat shape, `AiClient` maps through `ChatCall`, resolves links and tries the offerings in order, HTTP bindings and provider plugins for OpenAI-compatible servers, OpenRouter, Anthropic and Google, and the request-byte golden tests (`tests/golden`, `tests/converters/AllFixtures.test.ts`); P2 step s7b built (2026-12-08): the chat boundary on `ChatRequest`/`ChatResult`: `AiClient` and `IAiGenerator` take a `ChatRequest`, the agent loop builds it from the stored transcript (`AiMessage`, kept as the stored form) and reads an `AiTurn`, the sessions, the host, the model gateway codecs and the fakes are on the chat shape, and `AiContext`, `AiGeneration` and `IAiContextBinding` are deleted; the Bedrock request bytes of the main chat call are unchanged (`tests/golden/RequestBytes.test.ts` against fixtures captured before s7) and `tests/golden/ChatRequestLoop.test.ts` holds the `ChatRequest` the loop hands the client; the session usage items record reasoning tokens and the provider's cost; pending live gates: Bedrock with the AWS profile, paid models, OpenRouter, Anthropic, Gemini, Ollama, the running desktop app, and the unverified items of CONVERTERS.md; P4 built (step s9: `host.modelApi`, the `models:call` scope and per-token limits, the `/api/v1` and `/api/alpha` routes with SSE and the OpenRouter error envelope, the conformance and auth tests; described in docs/API_SERVER.md "The model API"); P4 pending: live paid-model calls, a real AWS profile, the decision on exposing the API outside the machine, streaming on responses and messages, a durable generation ledger; the rest not built (2026-12-08, against `main` at `606ea45d`). Supersedes [OPENROUTER_SHAPE_PLAN.md](OPENROUTER_SHAPE_PLAN.md) (which was written before the spec was read) and replaces the open points of [MODELS_EDITING_PLAN.md](MODELS_EDITING_PLAN.md) that concern addresses. Evidence: OpenRouter's `openapi.json` (fetched 2026-12-08, 3.4 MB, 137 paths, 1133 schemas), a repo map of the six aspects, a converter study for Bedrock, Anthropic, Google, OpenAI and Ollama, and a codegen trial. Nothing here is measured against a live service. Owner's decisions: follow the spec literally, decision models included; Bedrock, Anthropic and Google are converters from the OpenRouter shape; one shared entity for the session aspects; breaking the API and the storage is fine (no users). Route update (2026-12-08): the route parts of Part A (the paths `/api/v1`, `/api/alpha` and `/v1`) are superseded by [API_SHAPE_PLAN.md](API_SHAPE_PLAN.md) (the model API is under `/api/v1/ai`, the harness under `/api/v1/harness`); the session-operations parts stand.

Working files (scratch, not in the repo): `scratchpad/openrouter-ref/OPENROUTER_REFERENCE.md` (schema listing), `scratchpad/openrouter-ref/CODEGEN_ASSESSMENT.md`, `scratchpad/converters/CONVERTERS.md` (per-provider field tables). Their conclusions are summarised below; the plan's first phase moves what is needed into `docs/specs/research/`.

## Part A. The unified model API

> **Routes superseded.** The route strings in this Part (`/api/alpha/...`, `/v1/...`, the bare `/api/v1/...` of the OpenRouter-defined endpoints) are the plan's older spelling: [API_SHAPE_PLAN.md](API_SHAPE_PLAN.md) puts the model API under `/api/v1/ai` and the harness under `/api/v1/harness`. The Ollama `/v1/systemone` is Ollama's own route and is unchanged.

### What the spec gives us

One document with every surface we need, in one vocabulary:

| Surface | Path | Request / response schemas |
|---|---|---|
| Chat | `POST /chat/completions` | `ChatRequest` (reaches 137 schemas), `ChatResult`, stream `ChatStreamingResponse` / `ChatStreamChunk` |
| Responses | `POST /responses` | `ResponsesRequest` (238), `OpenResponsesResult`, 57 stream events |
| Messages (Anthropic shape) | `POST /messages` | `MessagesRequest` (133), `MessagesResult`, 8 stream events |
| Embeddings | `POST /embeddings`, `GET /embeddings/models` | 15 schemas |
| Rerank | `POST /rerank`, `GET /rerank/models` | 11 schemas |
| Decisions | `POST /systemone` and `POST /api/alpha/decisions`: **the same schema pair** | `DecisionsRequest`/`DecisionsResponse`: questions `noul`, `choice`, `score`, `box`; answers those plus `refusal` |
| Extractions (alpha) | `POST /api/alpha/extractions` | `ExtractionsRequest`/`ExtractionsResponse`: nine typed field kinds (text, number, date, time, datetime, duration, list, estimate, forecast) |
| Models, endpoints, generation | `GET /models`, `/models/user`, `/models/{author}/{slug}/endpoints`, `/generation`, `/generation/content` | model, endpoint, generation objects |

Spec quirks that the code must absorb (found in the reference pass): `nullable` (a 3.0 keyword) inside a 3.1 file; 202 open enums written as closed; `ResponsesRequest` has no required fields and `MessagesRequest.max_tokens` is optional; three token vocabularies (`prompt_tokens`, `input_tokens`, Anthropic's); there is no `ErrorResponse` schema (HTTP errors are 17 status-named schemas, `ApiErrorType` is a 27-value open enum); embeddings and rerank declare an SSE response they cannot produce; the alpha endpoints will drift.

### Decision 1: types come from the spec, generated and vendored

- Vendor a pruned copy of the spec (15 operations plus their error schemas: 729 schemas, 722 KB minified, 125 KB gzipped) with its source URL, fetch date and hash, in a new package `packages/openrouter` (name open), plus the generated Zod 4 schemas (about 318 KB).
- Generator: `@hey-api/openapi-ts` with its Zod 4 plugin, as a dev dependency only, pinned exactly (it is pre-1.0, 0.99). In the trial it ran in about 1 s, compiled under TypeScript 5.9 and 7.0.2, and 675 of the spec's 682 examples validated (the 7 failures are examples that contradict their own schemas). Types are derived with `z.input` / `z.infer`. Fallback if hey-api disappoints: Zod 4's `z.fromJSONSchema` (experimental, 658 of 659 examples).
- Post-processing the trial showed is needed: open enums generated closed (a new server value such as `service_tier: "turbo"` would break parsing of a response: make every response enum open); `nullable: true` ignored by the generator (a real bug: `BaseResponsesResult.text` rejects `null`); `additionalProperties: false` silently turned into key stripping in 78 places; the 57-member stream event union and `OutputItems` become unions of intersections (slow, poor messages: parse stream events by their `type` discriminator by hand).
- Guards: `test:guards` checks the vendored spec's hash and that regenerating gives no diff; a scheduled job compares against a fresh `openapi.json` and reports drift (the alpha endpoints will move). SSE framing and the `[DONE]` sentinel are hand-written.

### Decision 2: providers are converters from the OpenRouter shape

Each non-OpenRouter backend implements one interface (details in CONVERTERS.md):

```ts
interface ProviderConverter {
  capabilities(model): SupportedParameters          // feeds supported_parameters and the require_parameters check
  toProviderRequest(req: ChatRequest): ProviderRequest + dropped[]
  fromProviderResponse(res): ChatResult
  fromProviderStream(): stateful decoder of provider events into ChatStreamChunk
  errorMap(error): { code, error_type, message }    // ApiErrorType, status
}
```

- Unsupported fields follow OpenRouter's rule: drop and report, unless `provider.require_parameters` is true, then refuse with 400. A short list is always refused because dropping would give a wrong-shaped answer: unreadable content parts, a forced tool choice with no tools, strict schemas that cannot be emulated, `grammar`, `python`. OpenRouter has no slot for a drop report; it is a harness extension kept in the run record and `openrouter_metadata`.
- Cross-cutting traps found: usage arithmetic (Anthropic and Bedrock `input_tokens` exclude cache read and write, OpenRouter `prompt_tokens` include them; Gemini thought tokens are added to the candidate count); finish-reason maps; tool-call id and argument handling; role merging.
- Corrections to the repo's current Bedrock binding: Converse now has `outputConfig.textFormat` (json_schema), `outputConfig.effort`, `toolSpec.strict`, `serviceTier`, `requestMetadata`; `converseRequest` still refuses `response_format` (a forced tool is the fallback, not the default); Anthropic's top-level `cache_control` returns a 400 on `bedrock-runtime` and must become a `cachePoint`; `thinking_tokens` exists on Anthropic's final `message_delta` and fills `reasoning_tokens` (0 today). Reasoning rules change per model generation (Anthropic 4.7 and later reject `thinking: enabled`; Gemini 4 rejects `thinkingBudget`), so each converter keeps a per-model capability table like `bedrock/Claude.ts`. OpenAI Chat Completions returns no reasoning content (use the Responses API for it).
- Decision kinds (`systemone`, rerank, extractions, embeddings) get the same treatment: backends are Ollama `/v1/systemone` (local or cloud), OpenRouter itself, and an **LLM backend** that answers the same `DecisionsRequest` with a structured chat call. The LLM backend is the cascade's fallback; the caller never changes shape.

### Decision 3: model identity

`model` is the card id in OpenRouter form (`anthropic/claude-haiku-5-5`) and the provider is chosen with `provider.only` / `order` (`bedrock-eu`, `bedrock-us`, `ollama`, `openrouter`), exactly as OpenRouter does. This matches the models plan (models, providers, links as three lists; a link overrides per provider). The `<provider>:<wire id>` address becomes a display shorthand that resolves to a link; nothing stores it as the primary key. `models` (fallback list) and `provider.allow_fallbacks` give routing for free.

### How far the internal types change

Two options, owner to choose (recommendation first):

1. **Boundary change (recommended).** The model call boundary takes a `ChatRequest` and returns a `ChatResult` or chunk stream, and providers are converters. The agent loop's `AiMessage` transcript stays as the stored and in-memory form and is converted by one pair of pure functions (`toChatMessages`, `fromChatResult`); `reasoning_details` (signatures for replay), per-part `cache_control` and `cost` are added to the transcript types where the spec carries something they lack. Cheap, testable, and every stored transcript stays readable.
2. **Full replacement.** The transcript and every agent type become the generated types. Largest blast radius (`Messages.ts`, `generation/*`, the agent loop, sessions, storage, the app) for no new capability; it can follow later because (1) is its first step.

## Part B. Session operations: one entity for six aspects

### Findings that drive the shape (from the repo map)

- Three spellings per operation (`permissionCheck`, `permission_check`, prompt `op_decide`; the key-to-prompt-id mapper yields a prompt that does not exist) and four hand-kept copies of the tables (core, Doctor, Explain, the app's `Wire.ts`); memory resolve is outside the table, its settings sit in an untyped `embedding.judge` record in a plugin row.
- Settings in three roots per aspect (`agent.operations.<key>`, `graph.<group>`, node constructor arguments), no common `enabled` (`graph.catalogCheck` is a bare enum), summaries have two parallel groups, `options` is untyped, `SettingsGuard` never guards `operations.*`.
- Five call paths (graph node, by-hand `AgentOperations`, graphless `Around`, session actions `retitle` and `compact`, the embedder drain) each resolve model, settings and prompt on their own; only the node path emits `operation.*` events.
- Spend of title, facts, summaries, recall, catalogue and permission checks never reaches `session_message_usage` or the turn totals (only `turn`, `repair`, `route`, `memory_resolution`, `memory_embedding` do); `usage.report` cannot group by operation.
- History exists only for facts (change rows) and summaries (revisions); title is an overwritten column; recall, catalogue, decisions and permission verdicts live only as step records; failures, skips and the settings used are stored nowhere.
- `decide` and `classify` are wired into no default graph; the permission check and the catalogue check are the real decision volume. The permission check swallows a failed call (asks the person, emits no event) and shares its record kind with `decide`.

### The aspects and their operations

One table, one home (`core/src/operations/Names.ts` replaces `AI_PROMPT_IDS`, `AI_OPERATION_KEYS`, `AI_OPERATIONS` and the copies), ids `aspect.operation` in snake_case:

| Aspect | Operation | Today | Result value | Endpoint kinds it may use |
|---|---|---|---|---|
| `title` | `title.generate` | `title` | title text (+ who: model, first sentence, person) | chat, extractions |
| `memory` | `memory.extract` | `fact_extraction` | facts (kind, statement, labels) | chat, extractions |
| | `memory.recall` | `memory_recall` | selected facts | rerank, embeddings, systemone, chat |
| | `memory.resolve` | `memory_resolve` | same / updates / contradicts + target | systemone (choice), chat |
| `decisions` | `decisions.decide` | `decide` | yes/no + reason | systemone (noul), chat |
| | `decisions.classify` | `classify` | label + reason | systemone (choice), chat |
| `permission` | `permission.check` | `permissionCheck` (prompt `op_decide`) | allow / ask (never deny) | systemone (noul), chat |
| `summaries` | `summaries.session` | `summarize` (+ `summarize_update` rule) | summary revision | chat |
| | `summaries.turn` | `turn_summary` | turn summary | chat |
| `catalogue` | `catalogue.select` | `catalog_select` | tools to load, skills to suggest | rerank, systemone (choice), chat |

Prompt ids derive from the operation (`op_<aspect>_<operation>`); `permission.check` may name `op_decide` as its prompt (the owner's "same prompt") through an explicit `prompt` field, so the sharing is data, not a mapper quirk.

### Settings: one shape, per aspect, optionally per operation

```yaml
operations:                       # session type, session; replaces agent.operations.* and the graph.* switches
  model: anthropic/claude-haiku-5-5        # default LLM for side calls (today operations.model)
  title:
    enabled: true
    executors:                    # ordered chain; the cascade
      - endpoint: chat
        model: inherit            # or a card id
        provider: { only: [bedrock-eu] }
        request: { temperature: 0.1, max_tokens: 512, reasoning: { effort: none } }   # the generated ChatRequest subset
    prompt: { guidance: "..." }   # text replacement or guidance, validated against the operation's parameters
    budget: { max_tokens: 4000 }  # side-call allowance (today maxOperationTokens)
    options: { ... }              # typed per aspect (title: guidance; catalogue: recent, recent_chars; summaries: over_ratio, keep_recent_turns, strategy; memory: kinds, max_items, visibility, labels)
    operations:                   # optional per-operation override of the same shape
      recall: { executors: [...], options: { sources, candidates, min_relevance, max_items, max_tokens, judge } }
```

- `enabled` means the same everywhere (replaces `graph.title.enabled`, `graph.memory.enabled`, `graph.turnSummary.enabled`, `graph.catalogCheck`, `graph.compaction.enabled`, `history.strategy`).
- **Executor chain** is the decision-model cascade made structural: each entry is `{ endpoint, model, provider?, request?, min_confidence? }`. The run goes down the chain; an executor whose answer has `confidence` below its `min_confidence`, or that errors or times out, hands over to the next; the last entry is normally `chat` on the session's default LLM. Default chain: one `chat` executor with `model: inherit`, so today's behaviour is the default. Allowed endpoints per operation are in the table above and enforced by the schema.
- `options` is validated per aspect by Zod (no free record); `memory.resolve` moves from the plugin row to here, and `SettingsGuard` learns the rules (an operation may not raise the session's memory visibility, tools or budget).
- The Sessions tab renders one card per aspect from a catalogue method (below), so adding an aspect is data, not UI code. The Session prompts section folds into each card.
- **Sessions tab layout (owner's decision, 2026-12-08):** the Sessions settings page is split in two sub-tabs behind a segmented toggle, **General** and **Operations**. General holds what the page has today apart from the operations (Model, Approvals, Automations, Memory switches that are not operation settings, Limits, Tools, Advanced). Operations holds one card per aspect (title, memory, decisions, permission, summaries, catalogue): enabled, the executor chain (endpoint, model, provider, request settings, confidence threshold), the prompt, the budget, the aspect's typed options and per-operation overrides, and the run history entry point. The toggle is a segmented control (the app's existing toggle-group component), the chosen sub-tab is kept in the address (`?tab=types&view=operations`) so it can be linked, and the per-session settings dialog shows no Operations view.

### The run record

One record per operation run, one row per executor attempt:

```
session_operation_runs:     id (run_…), tenant, session_id, timeline_id, turn_id?, aspect, operation,
                            trigger (turn | afterwards | alongside | manual | background | tool_call),
                            status (ok | failed | skipped | escalated), skip_reason?,
                            result (JSON typed per operation), refs (ids it created or changed: memory ids, summary revision, tool call id),
                            supersedes_run_id?, settings_digest (executor chain + prompt id and version),
                            input_digest, decided_by (executor | person), started_at, finished_at
session_operation_attempts: run_id, n, endpoint, model, provider, status, confidence?, error_type?,
                            usage (the OpenRouter usage object: tokens, cached, reasoning, cost), latency_ms, generation_id?
```

- A person's action (a rename, a manual compaction, a corrected fact) is a run with `decided_by: person` and no attempt, so the history of an aspect is one query.
- The domain tables stay as the current-state projection written from runs (`sessions.title` and a `title_run_id` replacing `title_by`; `session_memories`, `session_summaries`, `session_turn_summaries`, tool-call decisions, the loaded set). `memory.resolve` verdicts, recall selections, catalogue picks, permission verdicts and failures become queryable rows.
- Usage: attempts feed the usage ledger with `purpose = aspect.operation` (turn calls keep `turn`), so cost, `usage.report` (group by `aspect` and `operation`) and `turns.calls` see every call. The `unattributed` and ad-hoc purposes go away.
- **Feeding history back** (the owner's "balance the current request against what was already extracted"): an operation declares which of its own recent runs it reads (`memory.extract` reads known facts, `title.generate` the previous titles and the reason it is being redone, `catalogue.select` the loaded set, `permission.check` prior verdicts for the same tool and shape); a bounded `history` input in the same request, in the side call only, never in the main prefix, so the cache is unaffected.
- Shadow mode for decision models is a flag on a chain entry (`shadow: true`: runs and records an attempt, never decides), so agreement and calibration come straight from `session_operation_attempts`.

### One code path, one event, new methods

- One `runOperation(operation, input, ctx)` in the agent package replaces `OperationNode`, the hand-rolled `Summarize`, `MemoryRecall`, `Approval#checkedBy`, `AgentOperations`, `Around.runAfterTurn` and the embedder drain's judge call; nodes become thin wrappers that choose the input and apply the result. Budget, skip rules, failure policy (`required`), executor chain, run record and event live there once.
- Events: `operation.completed`, `operation.failed`, `operation.skipped`, each carrying the run record; `conversation.titled`, `facts.extracted`, `memory.recalled`, `route.classified`, `route.decided`, `context.summarized` are removed (projections subscribe to `operation.completed` by operation). The permission check emits like the others, and a failed call is `operation.failed` with the fallback to the person recorded as `escalated`.
- Methods (breaking): `operations.catalogue` (the six aspects, their operations, allowed endpoints, defaults, option schemas: drives the UI and the CLI), `sessions.operations.list` (filter by aspect, operation, status, turn) and `.get`, `sessions.operations.run` (manual trigger: replaces `sessions.retitle` and `sessions.compact`), `usage.report` grouped by `aspect` / `operation`. `sessions.summaries.list` and `memory.facts.history` stay as views over the projections.

## Phases

| Phase | Scope | Notes |
|---|---|---|
| P0 | Vendor the pruned spec, generate Zod with hey-api, post-process, guards and the drift job; move the reference notes into `docs/specs/research/` | no behaviour change; unlocks P2 and P3 |
| P1 | Session operations: the table, the settings shape and migration of defaults, `runOperation`, run and attempt tables, projections, the single event, usage purposes, the methods, the Sessions tab cards, CLI, docs; the chain supports `chat` only at first | independent of the API shape; delivers per-aspect model and settings, history, and the normalisation the owner asked for |
| P2 | Chat boundary on `ChatRequest` / `ChatResult`; converters for Bedrock (existing code reshaped), Ollama, then Anthropic, OpenAI, Google and OpenRouter; the require-parameters policy; usage and reasoning fixes; `model` + `provider` resolution through the links catalogue | the models plan (three lists, overrides) lands here or just before |
| P3 | Decision kinds: systemone, rerank, extractions, embeddings through the same generator; Ollama `/v1/systemone`, OpenRouter, the LLM backend; confidence, shadow mode, calibration; the permission check on systemone only after the shadow data and the safety rules of the decision-model review | the allow-only, fail-closed rules for `permission.check` stand |
| P4 | Server routes `/api/v1/*` (chat, responses, messages, embeddings, rerank, systemone) behind API tokens and scopes, `X-Generation-Id`, generation stats from the run record | external exposure is a security decision |

P0 and P1 first. P1 does not depend on P2: the chain's `endpoint` and the `request` block are typed against the generated schemas when P0 is in, and against today's settings until then.

## Tests (AGENTS.md: short, table-driven, shared constants)

- P0: generated schemas validate the spec's examples (the 7 known bad ones listed as exceptions with the reason); the hash and regeneration guard; open enums accept an unknown value.
- P1: a table per operation (allowed endpoints, defaults, option schema); `runOperation` table (skip, fail, required, budget spent, chain escalates on low confidence, error, timeout); every call writes one run and its attempts and one ledger row; each aspect's projection from a run (title, facts, recall, summary, catalogue picks, permission verdict); a person's rename is a run; history feed-back input is bounded; a guard that no operation name or purpose literal exists outside the table; docs and `docs:check`.
- P2: per converter, golden request and response fixtures validated against the generated schemas, a policy matrix (pass, emulate, drop and report, refuse), usage arithmetic table, finish-reason and error maps, a stream decoder round trip, a cross-provider matrix, live contract checks in the style of `scripts/CacheBaseline.ts`.
- P3: decision codec tables per question and answer type; the cascade never maps an error, an out-of-range confidence or an unknown label to an allow; shadow runs never decide.

## Open decisions

1. Internal types: boundary change (recommended) or full replacement of the transcript types.
2. Model identity: OpenRouter form (`vendor/slug` plus `provider` preferences) as the primary key, the `provider:id` address as shorthand only (recommended).
3. The settings shape above: per aspect with an optional per-operation override and an executor chain, `operations.*` replacing `agent.operations.*` and the `graph.*` switches.
4. A person's action as a run with `decided_by: person` (recommended), or a separate audit table.
5. `@hey-api/openapi-ts` as a pinned dev dependency (recommended) versus a small custom generator.
6. Whether P1 lands before the models plan (it does not depend on it) and whether P0 and P1 start now.

## Unverified

Everything about live provider behaviour (the converter study read docs, not responses; Gemini docs reachable were summaries describing a newer interactions API, so `generateContent` stability is unknown); the alpha endpoints' stability; whether the server rejects unknown request keys (`additionalProperties: false`); whether hey-api's output stays stable across its pre-1.0 releases; the repo map's file:line citations were read from one exploration pass and not all re-read; the run-table design has no volume estimate (a run per side call per turn: reasonable, not measured).
