# OpenRouter as the canonical API shape: chat, responses, embeddings, rerank and decisions

Status: superseded by [UNIFIED_API_AND_SESSION_OPERATIONS_PLAN.md](UNIFIED_API_AND_SESSION_OPERATIONS_PLAN.md) (2026-12-08), written after the full OpenAPI spec was read; kept for its first reading. Proposal, not built (2026-12-08, against `main` at `606ea45d`). Read from the repo and from OpenRouter's and Ollama's public docs (fetched 2026-12-08; the fetch tool restated the pages in tables, so field names and enums are exact and JSON examples are not verbatim). The full OpenAPI spec (`https://openrouter.ai/openapi.json`) was NOT read; it should be the first step, see "Before building". For routes, [API_SHAPE_PLAN.md](API_SHAPE_PLAN.md) (2026-12-08) supersedes both this plan and the unified one: the model API is under `/api/v1/ai` and the harness under `/api/v1/harness`.

Owner's decisions: OpenRouter's shape is the shape to follow, beside the native AWS, Anthropic, OpenAI and Google ones; the decision API follows Ollama's `/v1/systemone`; every request, AWS included, must be servable through what OpenRouter accepts.

## Reading of the goal (confirm)

1. **Inbound**: the harness can accept an OpenRouter-shaped request (chat, responses, embeddings, rerank, decisions) and answer with an OpenRouter-shaped response, whatever backend serves it (Bedrock Converse, Anthropic, OpenAI, Google, Ollama, OpenRouter itself).
2. **Internal**: the harness's own calls (turns, operations, embeddings, decisions) are expressible in that same shape, so there is one request vocabulary, not a second one per backend.

The plan keeps today's `AiContext` as the internal representation (IR) and puts OpenRouter's shape in front of it as a codec, widening the IR where OpenRouter carries something it lacks. Replacing `AiContext` outright would touch `Messages.ts`, `generation/*` and every binding for no new capability; it can still happen later.

## What exists (gap summary)

- The only OpenAI-shaped surface is the per-turn loopback model gateway (`packages/harnesses/src/model-gateway`): Anthropic Messages, OpenAI Chat, OpenAI Responses, for coding CLIs, random per-turn token, not mounted by the API server. The API server has no `/chat/completions`, `/responses` or `/embeddings` route.
- The OpenAI Chat codec decodes text and data-URI images, function tools, `tool_choice`, `temperature`, `top_p`, `stop`, `max_tokens`; it silently drops `response_format`, `reasoning`, `parallel_tool_calls`, `logprobs`, `seed`, `top_k`, penalties, `provider`, `models`, `plugins`, `transforms`, `user`, `metadata`. It emits no reasoning, `reasoning_tokens` is 0, no `cost`, no OpenRouter `error` finish reason, no keep-alive comments.
- Backends: `bedrock_converse` and `ollama` only. No `anthropic`, `openai`, `google` or `openrouter` protocol.
- The catalogue already uses OpenRouter's model and endpoint objects and pricing keys (MODEL_CATALOGUE_PLAN.md); `supported_parameters` exists as a capability gate. `AiOutputModality` has no `decisions` or `rerank`.
- Internal limits that matter: temperature capped at 0..1, no `top_k`/`min_p`/penalties/`logit_bias`/`logprobs`/`parallel_tool_calls`/`reasoning.exclude`/`verbosity`, a tool result is a string only, usage has no reasoning tokens and no cost (cost comes from `IAiPricer` outside the call), `AiCallError` has no HTTP status or provider metadata, and the client refuses settings a card does not list whereas OpenRouter ignores them unless `provider.require_parameters` is set.

## Surfaces

| OpenRouter | Path | Harness today | Plan |
|---|---|---|---|
| Chat completions | `POST /api/v1/chat/completions` | gateway codec, narrow | full decode and encode (S1) |
| Responses | `POST /api/v1/responses` | gateway codec (Codex only) | align to OpenRouter's request and events (S1, schema not yet read) |
| Embeddings | `POST /api/v1/embeddings` | `AiClient.embed`, no route | route plus codec (S5) |
| Rerank | `POST /api/v1/rerank` | none | new kind, serves the catalogue ranking (S3/S5) |
| Decisions (alpha) | `POST /api/alpha/decisions` | none | new kind (S3) |
| Models, endpoints | `GET /api/v1/models`, `/models/{author}/{slug}/endpoints` | `models.list/get` (harness view) | an OpenRouter-shaped read beside them (S4) |
| Generation stats | `GET /api/v1/generation?id=` | none | from the run record (S4) |

## Canonical request and response

**Chat.** Accept every field OpenRouter documents (`messages`, `model`, `models`, `provider`, `stream`, `tools`, `tool_choice`, `parallel_tool_calls`, `response_format` (`text`, `json_object`, `json_schema`, `grammar`), `reasoning` (`effort`, `max_tokens`, `enabled`, `exclude`), `reasoning_effort`, `verbosity`, sampling (`temperature` 0..2, `top_p`, `top_k`, penalties, `min_p`, `top_a`, `logit_bias`), `logprobs`/`top_logprobs`, `seed`, `stop`, `max_tokens`/`max_completion_tokens`, `cache_control`, `prompt_cache_key`, `service_tier`, `user`, `metadata`, `session_id`, `trace`, `plugins`). Content parts: `text`, `image_url`, and the file/audio/video parts (chat names UNVERIFIED: the embeddings schema uses `input_audio`, `input_video`, `input_file`). `transforms` was not found in any fetched schema and is not planned.

**Response.** `chat.completion` with `id` (`gen-...`), `choices[].message` (`content`, `refusal`, `reasoning`, `reasoning_details`, `tool_calls`), `finish_reason` (`tool_calls`, `stop`, `length`, `content_filter`, `error`) and `native_finish_reason`, `usage` (`prompt_tokens`, `completion_tokens`, `total_tokens`, `prompt_tokens_details.cached_tokens` and `cache_write_tokens`, `completion_tokens_details.reasoning_tokens`, `cost`, `cost_details`), `system_fingerprint`, optional `openrouter_metadata` when the caller opts in with `X-OpenRouter-Metadata: enabled`.

**Streaming.** SSE of `chat.completion.chunk`; `: OPENROUTER PROCESSING` keep-alive comments; a final usage chunk (non-empty `choices` with a content-free delta, then `[DONE]`); a mid-stream failure is a chunk with a top-level `error` and `finish_reason: "error"` with HTTP status 200; failures before the stream starts are a normal JSON error with the real status.

**Errors.** `{ "error": { "code", "message", "metadata": { "error_type", "provider_code?", ... } } }`, status equals `error.code` before generation. `AiCallError` gains the HTTP status and an `error_type` (`context_length_exceeded`, `rate_limit_exceeded`, `provider_unavailable`, ...) so the mapping is lossless in both directions.

**Unsupported parameters.** One rule per surface: on the OpenRouter surface follow OpenRouter (drop what the backend cannot take and say so in `openrouter_metadata`; refuse with 400 when `provider.require_parameters` is true); internal callers keep today's refusal. The gate in `Execution.ts` becomes a policy parameter, not a second code path.

**Model ids.** `model` accepts both the OpenRouter form (`anthropic/claude-sonnet-5-5`, with `:variant` suffixes ignored or mapped) and the harness address (`bedrock-eu:eu.anthropic...`); `provider.order/only/ignore` picks among the providers that serve a card (the links of the models plan); `models` is an ordered fallback list; `max_price`, `sort`, `quantizations`, `zdr` and the other routing keys are accepted and applied where the catalogue has the data, reported as ignored otherwise. This needs `Client` to route and fall back, which it does not do today (the gateway pins one address per turn).

## Backends: what each can serve

| Backend | Protocol (new unless noted) | Maps well | Gaps and how to cover them |
|---|---|---|---|
| OpenRouter | `openrouter` (near pass-through) | everything, including decisions and rerank | alpha status of decisions |
| OpenAI (and compatible servers, Ollama `/v1`) | `openai` | chat, tools, `response_format`, `logprobs`, `seed`, embeddings | reasoning shape differs per family |
| Anthropic | `anthropic` | messages, tools, thinking, `cache_control` | no `logprobs`, no `seed`; `json_schema` via a forced tool |
| Google | `google` (Gemini `generateContent`) | messages, tools, `responseSchema`, embeddings | part and role mapping, safety settings; not yet researched |
| AWS Bedrock Converse | `bedrock_converse` (exists) | messages, `toolConfig`, `inferenceConfig`, `cachePoint`, reasoning via `additionalModelRequestFields` | no `logprobs` (no field in Converse request or response), `seed` and `response_format` refused today, `temperature` 0 refused; `json_schema` via a forced tool; `top_k` only where a model family takes it in `additionalModelRequestFields` (UNVERIFIED per family) |
| Ollama | `ollama` (exists) | chat, embed, `format`, `seed`, `think` | `tool_choice` refused today; decisions through `/v1/systemone` (below) |

So "every request, AWS included, served via what OpenRouter accepts" is true for the shape, and each backend reports what it dropped. Features Bedrock cannot do (token log probabilities, a seed) are reported, not faked, unless the owner wants an emulation.

## Decisions

OpenRouter's alpha `POST /api/alpha/decisions` and Ollama's `POST /v1/systemone` are the same shape, so one canonical decision request covers both and the "decision model" of the earlier design becomes a backend of it.

- **Request:** `model`, `state` (string, object or array), `questions` (map of name to question, 1..64 on Ollama), `assets` (OpenRouter: base64 images referenced from the text) or `images` (Ollama), `provider` and `keep_alive` on the respective sides. Question types: `noul` (yes/no; `criteria` may give the `'true'` and `'false'` descriptions), `choice` (`criteria` map of option to description), `score` (`criteria` array, lowest first, 2..10), and `box` (bounding box, Jev endpoints only; not planned).
- **Response:** `{ id, model, provider, answers, usage }`; `noul` answer: `noul` (probability of true, 0..1) and `confidence`; `choice`: `choice`, `probabilities`, `confidence`; `score`: `score` (probability-weighted index), `legend`, `probabilities`, `confidence`; plus a `refusal` answer. `confidence` is `1 - H(p)/ln(N)` (Ollama doc), explicitly not calibrated correctness.
- **Discovery:** `GET /api/v1/models?output_modalities=decisions` on OpenRouter; for the harness, a `decisions` value on `AiOutputModality` and a `decision` settings kind.
- **Backends:** (1) Ollama `/v1/systemone` (local or cloud, v0.35.0 or later), (2) OpenRouter decisions, (3) an **LLM backend** that answers the same request with a structured-output chat call, or chat `logprobs` where the provider has them. Backend (3) is the owner's fallback: the cascade is the same request sent to a decision model first and, below the aspect's confidence threshold or on error, to the LLM backend. The caller never changes shape.
- **Mapping of the harness's decision sites:** the permission check is a `noul` question, `classify` is a `choice`, `decide` is a `noul` or `choice`, the catalogue check is a `choice` over the candidates (or better a **rerank** request: the query against each tool's name and description, with `top_n`, which OpenRouter's rerank endpoint models directly).
- **Safety rules from the earlier decision-model review stand** (fail-closed permission checks, no allow on low confidence, run the model before the side-call budget gate and cap only the LLM leg, a run record for every decision). They are policy on top of this shape, not part of it.
- Both decision APIs are young (OpenRouter's is marked alpha and "may change"; Ollama's needs recent versions): the codec is versioned, with fixtures from the real services.

## Changes to the internal representation

`AiResolvedTextSettings`: `temperature` to 0..2, add `topK`, `minP`, `topA`, `frequencyPenalty`, `presencePenalty`, `repetitionPenalty`, `logitBias`, `logprobs`, `topLogprobs`, `parallelToolCalls`, `verbosity`, `reasoning.exclude`, `responseFormat` typed (not a free record). `AiContext`: a `routing` block (`provider`, `models`) next to `settings`, not a text knob. `AiUsage`: `reasoningTokens`, `cost` and its parts (from the pricer, filled at the codec boundary). `AiGeneration`: the raw provider stop reason (for `native_finish_reason`), `logprobs`, `openrouterMetadata`. `AiMessage`: per-part `cache_control` mapped onto the existing `cache_point` parts, a tool result that may carry parts, annotations and citations on text. `AiCallError`: `httpStatus` and `errorType`. New kinds in the settings union: `decision` and `rerank`. Usage convention: core `inputTokens` is uncached input and the codec adds cache read and write to get `prompt_tokens`; that stays inside the codec.

## Server surface

A route family `/api/v1/*` (and `/api/alpha/decisions`) mounted by `apps/agent-harness-api` through the gateway codecs, behind the existing bearer API tokens and scopes (a new scope for model calls), with per-token limits, `X-Generation-Id` on every response and the generation stats from the run record. The model gateway keeps serving the coding CLIs and becomes one more user of the same codecs. External exposure of model calls is a security and cost decision (open decision 5).

## Before building

1. Fetch `https://openrouter.ai/openapi.json` and generate the request, response and chunk schemas from it; this replaces the table-reading above as the source of truth and fills the unread parts (Responses request and events, chat message-part names, `GET /embeddings/models`, `GET /models/user`, `top_logprobs`, `include_reasoning` and `top_k` inconsistencies noted between pages).
2. Check Ollama's `/v1/systemone` against a local server (does the installed Ollama have it, which models) and the cloud variant.
3. Verify per backend what is possible: Bedrock `additionalModelRequestFields` for `top_k` per model family, Gemini mapping, Anthropic effort mapping.

## Phases

| Phase | Scope |
|---|---|
| S0 | The three checks above; generated schemas and golden fixtures |
| S1 | IR widening; OpenRouter chat codec in the gateway (decode, encode, stream, errors, usage and cost); conformance tests that validate every emitted body against the generated schema |
| S2 | `openai`, `anthropic`, `google` and `openrouter` bindings; `Client` routing with `provider` preferences and `models` fallback; the require-parameters policy |
| S3 | `decision` and `rerank` kinds: settings, ports, Ollama `/v1/systemone`, OpenRouter decisions, the LLM backend, the cascade, the run record; the operations (`decide`, `classify`, permission check, catalogue check) move onto them |
| S4 | The `/api/v1` routes, auth and scopes, models and generation reads |
| S5 | Embeddings route and codec; rerank route |

## Tests

Short, table-driven (AGENTS.md): per codec a table of request fields to IR and back; every emitted response, chunk and error validated against the generated OpenRouter schema; per backend a table of what is mapped, dropped and refused; a decision-codec table per question type (probabilities sum to 1, confidence in 0..1); the cascade never turns an error, an out-of-range confidence or an unknown label into an allow; guards: wire strings (`finish_reason` values, error types, route paths, question types) in one home. Live checks per backend in the style of `scripts/CacheBaseline.ts`, and a latency and agreement comparison of decision models against the LLM backend.

## Open decisions

1. Confirm the reading of the goal (inbound codec plus one internal vocabulary) and the IR-first approach.
2. Model id form: accept both `vendor/slug` and the harness address, or move to `vendor/slug` plus `provider` preferences only.
3. Unsupported-parameter policy per surface (OpenRouter's drop-and-report on the OpenRouter surface, refuse for internal callers).
4. Which backends first: `openai` (also covers Ollama `/v1` and compatible servers) and `anthropic` are the cheapest; `google` is the least known.
5. Whether `/api/v1` is exposed to external clients, and under which auth and limits.
6. Whether to emulate what a backend lacks (a seed, token log probabilities) or only report it.
7. Whether to depend on the alpha decisions API or only on Ollama's plus the LLM backend until it stabilises.

## Unverified

The Responses API request schema and events; the chat message-part names for audio, video and file; `top_k`, `top_p` and `top_logprobs` bounds (pages disagree); `GET /embeddings/models` and `GET /models/user`; Ollama `/api/chat` log probabilities (not needed by the decision shape); Gemini mapping; `top_k` through Bedrock `additionalModelRequestFields`; how OpenRouter treats `:variant` suffixes beyond `:free`; the repo's file:line citations come from an exploration pass and were not all re-read.
