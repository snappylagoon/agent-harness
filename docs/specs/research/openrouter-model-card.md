# OpenRouter model card format - field-by-field specification
Research snapshot fetched on 2026-12-01 from first-party openrouter.ai endpoints (public, no key). Third-party data: the live list changes daily; re-fetch before relying on a value.

Fetch date: 2026-12-01 (all fetches the same day, no API key, no identifying data sent). Raw captures are in `...\scratchpad\research\raw\`.

## 0. Sources fetched (all 2026-12-01, via curl, HTTP 200 unless stated)

Live JSON:
- https://openrouter.ai/api/v1/models  (910,178 bytes; 469 models; `total_count`=469; `links.next`=null)
- https://openrouter.ai/api/v1/embeddings/models  (40 embedding models; `total_count`=40)
- https://openrouter.ai/api/v1/models/openai/gpt-6.2-astra-pro/endpoints, .../google/gemini-embedding-2/endpoints, .../meta-llama/llama-3.3-70b-instruct/endpoints
- 104 further `/api/v1/models/{author}/{slug}/endpoints` responses (every 5th model of the list plus all image-output, audio-output and video-output models): 253 endpoint objects, used for endpoint-field statistics
- https://openrouter.ai/api/v1/images/models (66), /videos/models (30), /audio/speech/models (39). `/api/v1/rerank/models` returned 404.
- https://openrouter.ai/openapi.json  (OpenAPI 3.1.0, "OpenRouter API" 1.0.0, 3,214,631 bytes). This is the authoritative schema; quoted below as "OpenAPI".

Docs (Markdown versions, https://openrouter.ai/docs/...):
- llms.txt and _llms/docs.txt (index)
- guides/overview/models.md  (the "Models" guide, which holds the Models API schema section)
- api_reference/parameters.md  (the "Parameters" page; the `api-reference/parameters` URL 307-redirects to it)
- guides/routing/provider-selection.md  (provider routing)
- guides/routing/model-variants/overview.md
- guides/best-practices/prompt-caching.md, guides/best-practices/reasoning-tokens.md
- guides/overview/multimodal/{overview,pdfs,image-understanding,audio,videos,image-generation}.md
- guides/features/service-tiers.md, guides/features/batch-api.md, guides/routing/private-endpoints.md
- 404s: api-reference/embeddings/list-embeddings-models.md, api-reference/endpoints/list-endpoints.md (the real API-reference pages were not found under those paths; the OpenAPI document was used instead).

Important structural fact: the API reference "model object" is NOT a provider-free card. The model-level object carries `pricing`, `top_provider`, `supported_parameters` that the docs describe as "Pricing from the top provider for this model" (guides/overview/models.md). A provider-neutral card plus provider overrides is the shape of the system (model entry + `/endpoints` list), but the model-level fields are themselves derived from the "top" endpoint, not independent. See section 2.3.

## 1. The model object (`GET /api/v1/models` -> `data[]`)

Response envelope (docs + OpenAPI `ModelsListResponse`, live-confirmed): `{ "data": Model[], "total_count": integer, "links": { "next": string|null } }`. Pagination is opt-in (`offset` >= 0, `limit` default 500, max 1000); with neither given the full list is returned and `links.next` is null. Query filters (OpenAPI + docs): `category` (programming, roleplay, marketing, marketing/seo, technology, science, translation, legal, finance, health, trivia, academia), `supported_parameters` (comma list), `output_modalities` (comma list of text,image,embeddings,audio,video,rerank,decisions,speech,transcription, or `all`; DEFAULT is `text`), `input_modalities`, `endpoints` (filter by API path served), `sort`. Docs example output (copied): "Text models: 477 / Image models: 74 / Text and image models: 538 / Decision models: 45 / All models: 743". Live default list today: 469 (see section 6).

OpenAPI `Model.required` = id, canonical_slug, name, created, pricing, context_length, architecture, top_provider, per_request_limits, supported_parameters, default_parameters, supported_voices, links, endpoints. "Live count" below is out of 469 models in the live list.

| Field | Type | Null/absent | Meaning, units | Live |
|---|---|---|---|---|
| `id` | string | required, never null | Routable model id `author/slug` used in the request `model` field. May carry a catalog-variant suffix (`:free`, `:batch`). Alias ids start with `~` (e.g. `~google/gemini-hydrogen-latest`). | 469 |
| `canonical_slug` | string | required | Docs: "Permanent slug for the model that never changes". Usually `id` plus a date stamp (`openai/gpt-6.2-astra-pro-20261117`); equals `id` for 126/469 models. | 469 |
| `name` | string | required | Display name, e.g. "OpenAI: GPT-6.2 Astra Pro". Variants append " (free)". | 469 |
| `created` | integer | required | Unix timestamp (seconds). Docs: "when the model was added to OpenRouter". Live range 2023-05-28 .. 2026-12-01. | 469 |
| `description` | string | required | Free text, often Markdown links; in the list 413/469 end with "..." (server-side truncation; max length 336 chars). | 469 |
| `context_length` | integer or null (OpenAPI: `["integer","null"]`) | non-null in all 469 live | Maximum context window in tokens (input+output share it). | 469 |
| `hugging_face_id` | string or null | key present in all live; null 189, non-empty string 178, EMPTY string "" 102 | Hugging Face repo id. Empty string and null both mean "none". | 469 |
| `architecture` | object | required | See 1.1. | 469 |
| `pricing` | object | required | See 1.2. Docs: "Pricing from the top provider for this model". | 469 |
| `top_provider` | object | required | See 1.3. | 469 |
| `per_request_limits` | object or null: `{prompt_tokens:number, completion_tokens:number}` (OpenAPI `PerRequestLimits`) | live: null for all 469 and all 40 embeddings | Docs: "Rate limiting information (null if no limits)". Never populated in the live data. | 469 (all null) |
| `supported_parameters` | string[] (enum `Parameter`) | required; may be empty array (all 40 embedding models) | Request parameters OpenRouter accepts for the model. See 1.4 and section 3. | 469 |
| `default_parameters` | object or null | required; live always an object (never null) | See 1.5. | 469 |
| `supported_voices` | string[] or null | required; live null for all 469 | OpenAPI: "List of supported voice identifiers for TTS models. Null for non-TTS models." The TTS models live in `/audio/speech/models`, not here. | 469 (all null) |
| `knowledge_cutoff` | string (YYYY-MM-DD) or null | optional in OpenAPI; present in all 469 live: null 331, string 138 | OpenAPI: "The date up to which the model was trained on data. ISO 8601 date string or null if unknown." | 469 |
| `expiration_date` | string (YYYY-MM-DD) or null | optional in OpenAPI; live present in all, null 452, string 17 | OpenAPI: "The date after which the model may be removed. ISO 8601 date string (YYYY-MM-DD) or null if no expiration." Docs: "Deprecation date for the model endpoint (null if not deprecated)". See 1.6 and section 5. | 17 non-null |
| `links` | object `{details: string}` | required | `links.details` is a relative URL to the endpoints list, built from `canonical_slug` (e.g. `/api/v1/models/upstage/solar-mini-4-5-20261125/endpoints`), not from `id`. | 469 |
| `endpoints` | string[] | required | OpenAPI: "Request API paths that serve this model, derived from the same modality and adapter rules the routers use. A model served only through an alpha surface lists only that path." NOT provider endpoints; these are OpenRouter API routes. Live values in 1.7. | 469 |
| `alias_target` | object `{slug:string, name:string}` | absent unless the model is a tilde alias | OpenAPI: "Concrete model targeted by this tilde-latest alias". `slug` is the routable id of the concrete model. | 23 |
| `reasoning` | object | OMITTED for non-reasoning and dynamic router models (OpenAPI) | See 1.8. | 350 present, 119 absent |
| `benchmarks` | object | omitted when no data (docs + OpenAPI) | Third-party rankings, see 1.9. | 268 present |

### 1.1 `architecture`

| Field | Type | Null | Meaning |
|---|---|---|---|
| `modality` | string or null (OpenAPI type `["string","null"]`, required) | all 469 live are non-null strings | Shorthand `inputs->outputs`, each side joined by `+`, always in the order text, image, file, audio, video (e.g. `text+image+file+audio+video->text`). Docs say only "Primary modality of the model". The string is derived data; the arrays are the source of truth (the arrays are NOT in a stable order, 249/469 are unsorted, 147 differ textually from the modality string only by ordering). |
| `input_modalities` | string[] of `text, image, file, audio, video` (OpenAPI `InputModality`, open enum: `x-speakeasy-unknown-values: allow`) | required | Accepted input kinds. |
| `output_modalities` | string[] of `text, image, embeddings, audio, video, rerank, decisions, speech, transcription` (OpenAPI `OutputModality`) | required | Produced output kinds. Live in `/models`: text, image, audio, video; `embeddings` only in `/embeddings/models`. |
| `tokenizer` | string (OpenAPI enum `ModelGroup`) | OpenAPI: optional in list, required in endpoints response; live always present | Tokenizer FAMILY used for counting and billing, not a model name. OpenAPI enum: Router, Media, Other, GPT, Claude, Gemini, Gemma, Grok, Cohere, Nova, Qwen, Yi, DeepSeek, Mistral, Llama2, Llama3, Llama4, PaLM, RWKV, Qwen3. Docs: "Costs are displayed and billed according to the tokenizer for the model in use." |
| `instruct_type` | string or null | null for 443/469 | Prompt-template family (OpenAPI enum `InstructType`): none, airoboros, alpaca, alpaca-modif, chatml, claude, code-llama, gemma, llama2, llama3, mistral, nemotron, neural, openchat, phi3, rwkv, vicuna, zephyr, deepseek-r1, deepseek-v3.1, qwq, qwen3, null. |

The embeddings list additionally carries top-level typed `input_modalities` / `output_modalities` arrays (see 1.10) that duplicate and enrich `architecture.*_modalities`.

### 1.2 `pricing` (OpenAPI `PublicPricing`; all price values are STRINGS)

Docs: "All pricing values are in USD per token/request/unit. A value of "0" indicates the feature is free." The OpenAPI text per key is more precise (quoted):

| Key | OpenAPI description (verbatim) | Live count (of 469) |
|---|---|---|
| `prompt` | "Price in USD per token for prompt (input) processing" - required | 469 |
| `completion` | "Price in USD per token for completion (output) generation" - required | 469 |
| `request` | "Price in USD per request. For rerank endpoints priced by search unit, this is the price in USD per search unit..." | 0 in `/models` and `/embeddings/models` today (documented, never emitted in live list) |
| `image` | "Price in USD per input image" | 36 (and 4 of 40 embedding models) |
| `image_token` | "Price in USD per image token" | 0 in /models; 4 of 40 embedding models |
| `image_output` | "Price in USD per output image" | 9 |
| `audio` | "Price in USD per audio input token" | 39 (3 embedding) |
| `audio_output` | "Price in USD per audio output token" | 2 (gpt-audio, gpt-audio-mini) |
| `input_audio_cache` | "Price in USD per cached audio input token" | 34 |
| `input_cache_read` | "Price in USD per cached input token (read)" | 341 |
| `input_cache_write` | "Price per cache-write token, in USD per token. For providers with multiple cache TTLs (e.g. Anthropic), this is the default (5-minute) cache-write rate." | 117 |
| `input_cache_write_1h` | "Price per 1-hour cache-write token, in USD per token. Only present for providers that price an extended (1-hour) cache TTL separately, such as Anthropic." | 35 |
| `internal_reasoning` | "Price in USD per internal reasoning token" | 37 |
| `web_search` | "Price in USD per web search" | 197 |
| `overrides` | array of `PricingOverride` (below); the only non-string key | 85 |
| `discount` | number: "Fractional discount applied to this endpoint's pricing; the price is multiplied by (1 - discount) (0 = no discount, 1 = free)" | 0 in model list; present in EVERY endpoint object (value 0 for 227/253 sampled; others 0.05-0.7) |

Unit anomalies (verify before adopting): the docs call `image` "per input image" while live `google/gemini-hydrogen-latest` carries `image` = "0.0000015", numerically equal to its `prompt` price (a per-token-scale number). `pricing.web_search` is "0.01"/"0.014" (USD per search). For `internal_reasoning` the reasoning guide says reasoning tokens "are considered output tokens and charged accordingly" (section 5). Keys present for a model are emitted only if the model has that price; absent key = not priced separately (fall back as in section 5), not zero.

`PricingOverride` (OpenAPI; live-confirmed keys): conditions `min_prompt_tokens` (number, "applies when the total prompt tokens of a request are strictly greater than this threshold"), `utc_start`, `utc_end` (HHMM clock numbers, half-open window `[utc_start, utc_end)`, may wrap midnight), `utc_days` (array of monday..sunday); price keys `prompt, completion, audio, input_audio_cache, input_cache_read, input_cache_write, input_cache_write_1h`. Live override entries: min_prompt_tokens 84, utc_start/utc_end 6, no utc_days seen.

### 1.3 `top_provider`

| Field | Type | Meaning |
|---|---|---|
| `context_length` | integer or null | "Context length from the top provider". Live: null for 10 models (router models); differs from model `context_length` for 26 models. In 16 of those the model-level value is LARGER than the top provider's (never smaller), e.g. `qwen/qwen3.8-27b` context_length 1024000 vs top_provider 262144. |
| `max_completion_tokens` | integer or null | "Maximum completion tokens from the top provider. Input and output tokens share the context window, so the effective maximum output for a request is further limited by the context remaining after input tokens." Live null for 7 router models; null for 38 of 40 embedding models. |
| `is_moderated` | boolean (required) | "Whether the top provider moderates content". True for 140/469. |

### 1.4 `supported_parameters`
OpenAPI `Parameter` enum (27 values, open enum): temperature, top_p, top_k, min_p, top_a, frequency_penalty, presence_penalty, repetition_penalty, max_tokens, max_completion_tokens, logit_bias, logprobs, top_logprobs, prediction, seed, response_format, structured_outputs, strict_tool_schemas, stop, tools, tool_choice, parallel_tool_calls, include_reasoning, reasoning, reasoning_effort, web_search_options, verbosity. Live usage with counts is in section 3.

### 1.5 `default_parameters`
OpenAPI `DefaultParameters`: object, `additionalProperties: false`, keys `temperature, top_p, frequency_penalty, presence_penalty, repetition_penalty` (number or null) and `top_k` (integer or null); schema type `["object","null"]`. Live: always an object. Three shapes seen: `{}` (empty; no known defaults), all six keys with value null (known keys, no default), or some keys with numbers (e.g. `{ "top_p": 0.95 }`). Of 469 models 248 have `temperature` key, 239 `top_p`, 209 `frequency_penalty`, 160 `top_k`, 149 `repetition_penalty`, 146 `presence_penalty`; 968 key values are null and 183 are numbers across the list. Meaning (docs, models guide row): "Default parameter values for this model (null if none)". Per the parameters page, OpenRouter does not inject these: "When a sampling parameter is absent from your request, OpenRouter omits it upstream rather than substituting a hardcoded value, so the provider applies its own default. The 'Default' listed for each parameter below is the conventional value, not one OpenRouter injects."

### 1.6 `expiration_date`
17 of 469 models have a date (all between 2026-12-03 and 2027-01-31 today): upstage/solar-mini4 (2026-12-03), mistralai/mistral-medium-3-5 (2027-01-31), openai/gpt-5-image, openai/gpt-5-pro(:batch), openai/gpt-5(:batch), openai/gpt-5-mini(:batch), openai/gpt-5-nano(:batch), openai/o3-pro, openai/o3(:batch) (all 2026-12-11), moonshotai/kimi-k2-0905, z-ai/glm-4.5v, z-ai/glm-4.5 (2026-12-31). No separate "deprecated" boolean or "successor/replacement" field exists in the schema.

### 1.7 `endpoints` (model-level, API paths) live values
`/api/v1/chat/completions` 375, `/api/v1/completions` 375, `/api/v1/messages` 375, `/api/v1/responses` 375, `/api/v1/batches` 94 (all `:batch` variants), `/api/v1/images` 9, `/api/v1/videos` 2, `/api/alpha/extractions` 3; embeddings list: `/api/v1/embeddings` 40. Docs: the `endpoints` query filter accepts these same paths (an unknown path returns 400).

### 1.8 `reasoning` (OpenAPI `ModelReasoning`; present on 350/469)
- `mandatory` boolean (required): "When true, reasoning cannot be disabled and effort "none" is rejected." (350 present)
- `default_enabled` boolean, optional: default `reasoning.enabled` when unset (188)
- `supported_efforts` array or null of `max, xhigh, high, medium, low, minimal, none` (`ReasoningEffort`), "in descending effort order (highest first). Null means no allowlist - all gateway effort values are accepted." (243)
- `default_effort`, one of same enum, optional (243): "Default reasoning effort when the client enables reasoning without specifying effort."
- `supports_max_tokens` boolean, present and true only when the model accepts `reasoning.max_tokens` (9 models, Anthropic-style)
OpenAPI: "Omitted for non-reasoning models and dynamic router models."

### 1.9 `benchmarks` (268/469)
- `design_arena`: array of `{arena:string, category:string, elo:number, win_rate:number, rank:integer}` (may be empty array)
- `artificial_analysis` (214/469): 13 numeric-or-null indexes: agentic_index, coding_index (both deprecated, always null live: 214/214), cyber_index, decision_index, economics_index, engineering_index, finance_and_accounting_index, healthcare_and_medical_index, intelligence_index, legal_index, multilingual_index, openness_index, strategy_and_ops_index. OpenAPI asks consumers to "Attribute Artificial Analysis when you republish them".
Third-party, volatile data; not a model card property proper.

### 1.10 Embeddings model (`GET /api/v1/embeddings/models`, OpenAPI `EmbeddingsModel`)
Same as Model (allOf) minus `reasoning`, `benchmarks`, `alias_target` (none live), plus two typed arrays that follow "the Models API V2 document":
- `input_modalities`: array of typed input descriptors. Live: `{ "type":"text", "supported_inputs": { "max_context_length": { "value": <int>, "unit": "token" } } }` and bare `{ "type":"image" }` / `file` / `audio` / `video` (no limits). OpenAPI `ModelInputModalityV2` allows richer `supported_inputs` (text: `max_context_length`, `max_prompt_length`; image: `detail_levels`, `formats` (image/png, jpeg, webp, gif), `max_content_size_bytes`, `references`, `role`, `sources`; video formats video/mp4, video/webm; unit enum second, pixel, byte, token, character) plus `passthrough_parameters`; the live embedding entries use only the text `max_context_length`.
- `output_modalities`: `[ { "type":"embeddings", "supported_parameters": { "encoding_format": { "type":"enum", "values":["float","base64"] } } } ]` (all 40 identical).
`ParameterDescriptor` (OpenAPI): `type` in range, integer, boolean, enum, array, object, unknown, with `default`, `min`, `max`, `unit`, `values`, `items`, `properties`, `max_items`.
**The embedding card does NOT carry vector dimensions, a `dimensions` parameter range, nor a maximum batch size / inputs per request / max tokens per request.** What it does carry: `context_length` (max tokens per input), `top_provider.max_completion_tokens` (null for 38/40), `supported_parameters: []` (empty for all 40), and `output_modalities[].supported_parameters.encoding_format` (float|base64). Dimensions appear only as prose inside `description` for 16 of 40 models (e.g. amazon/titan-embed-text-v1: "returns fixed 1,536-dimension vectors; the `dimensions` parameter is..."). Embedding pricing: `prompt` per input token, `completion` "0", optional `image`, `image_token`, `audio`.

### 1.11 Other model lists (different schemas, FYI)
- `/api/v1/images/models` (66): `{id, name, description, created, architecture{input_modalities,output_modalities}, supported_parameters (object of descriptors e.g. aspect_ratio enum, n range, input_references range), supports_streaming, input_modalities[], output_modalities[], endpoints (string path)}`; pricing is per endpoint as `pricing[]` lines with `billable` (output_image, input_image, input_reference), `unit` (image, megapixel, token), `cost_usd`, optional `variant` (guides/overview/multimodal/image-generation.md).
- `/api/v1/videos/models` (30): `{id, canonical_slug, hugging_face_id, name, created, description, supported_resolutions, supported_aspect_ratios, supported_sizes, supported_durations, supported_frame_images, upscale_factor, creativity, generate_audio, seed, pricing_skus (e.g. {"duration_seconds_1080p":"0.05"}), allowed_passthrough_parameters, input_modalities[], output_modalities[]}`.
- `/api/v1/audio/speech/models` (39): `{id, name, description, created, input_modalities[], output_modalities[{type:"speech", supported_parameters{voice enum ...}}]}`.
- Rerank and "decisions" models exist per OpenAPI (`RerankModel`, `TaskClassificationModel`); the rerank list path 404ed unauthenticated and decisions models are not in the default list.

## 2. The endpoint (provider offering) object

`GET /api/v1/models/{author}/{slug}/endpoints` -> `{ "data": { id, name, created, description, architecture, endpoints: PublicEndpoint[] } }` (OpenAPI `ListEndpointsResponse`; required: id, name, created, description, architecture, endpoints). Live: no model-level `pricing`, `context_length`, `supported_parameters`, `canonical_slug`, `top_provider` inside `data`; `architecture` here has `tokenizer`, `instruct_type`, `modality`, `input_modalities`, `output_modalities`, all required. Both the id path and the dated canonical-slug path (the form given by `links.details`) returned HTTP 200. Docs (variants page): a catalog-variant suffix on a model with no such entry returns "200 with an empty `endpoints` array".

### 2.1 `PublicEndpoint` fields (OpenAPI required list: name, model_id, model_name, context_length, pricing, provider_name, tag, service_tier, quantization, max_completion_tokens, max_prompt_tokens, supported_parameters, supports_tool_choice, uptime_last_30m, uptime_last_5m, uptime_last_1d, supports_implicit_caching, native_tools, supports_diarization, latency_last_30m, throughput_last_30m). All 25 keys below were present on all 253 sampled live endpoints.

| Field | Type | Null | Meaning |
|---|---|---|---|
| `name` | string | no | "<Provider> \| <permaslug>" e.g. "DeepInfra \| meta-llama/llama-3.3-70b-instruct". |
| `model_id` | string | no | "The unique identifier for the model (permaslug)". Live equals the model `id` (e.g. `openai/gpt-6.2-astra-pro`). |
| `model_name` | string | no | Model display name. |
| `provider_name` | string (OpenAPI `ProviderName` enum) | no | Provider display name (OpenAI, Azure, DeepInfra, AkashML, Google AI Studio, ...). |
| `tag` | string | no | Provider routing slug, the thing you use in `provider.order/only/ignore`. Forms: `openai`, `azure`, `deepinfra/turbo`, `akashml/fp8`, `google-vertex/us`, `google-vertex/global`, `openai/fast`, `openai/ultrafast`. Docs (provider-selection): a base slug such as `google-vertex` matches all its variants/regions; service-tier endpoints (`openai/fast`, `google-vertex/flex`) are selected with `service_tier` or the tier-suffixed slug. |
| `service_tier` | `flex` \| `priority` \| `ultrafast` \| null | yes | OpenAPI: "The service tier this endpoint sells, or null for a standard endpoint... Always the canonical tier: priority covers the fast request alias and the turbo, highspeed, and prime provider model-id spellings". Live (253): null 214, priority 21, flex 17, ultrafast 1. |
| `quantization` | enum or null | schema allows null | Weight precision. OpenAPI enum: int4, int8, fp4, mxfp4, nvfp4, fp6, fp8, mxfp8, fp16, bf16, fp32, unknown. Live (253): unknown 148, fp8 66, fp4 21, bf16 6, nvfp4 4, int4 3, mxfp4 3, fp32 1, fp16 1. Docs (provider-selection) `provider.quantizations` filters on these values. |
| `context_length` | integer | no | Endpoint's own context window (differs from model-level for 35/253 sampled). |
| `max_completion_tokens` | integer or null | schema allows null; non-null 253/253 live | Per-endpoint output cap. Same share-the-window caveat as top_provider. |
| `max_prompt_tokens` | integer or null | null for 227/253 | Per-endpoint input-token cap, when it is lower than context minus output (e.g. 922000 for a 1,050,000 window with 128,000 output). |
| `pricing` | object | no | OpenAPI `Pricing`: same keys as 1.2 plus `discount` (always present live) and `overrides`. Live key counts over 253: prompt 253, completion 253, discount 253, input_cache_read 219, web_search 89, input_cache_write 59, overrides 35, image 26, audio 30, input_audio_cache 26, internal_reasoning 27, image_output 14, input_cache_write_1h 13, audio_output 2. Units as in 1.2. |
| `supported_parameters` | string[] | no | The endpoint's own parameter set (values from the same enum). |
| `supports_tool_choice` | object `{none,auto,required,function}` booleans, all required | no | OpenAPI: "`tool_choice` in `supported_parameters` only says the parameter is accepted; these flags say which of its values passed testing." |
| `status` | integer enum 0, -1, -2, -3, -5, -10 | no | OpenAPI `EndpointStatus`. Only the enumeration is published; no meaning text was found for the negative values. Live (253): 0 = 239, -2 = 6, -5 = 8 (the -5 rows had uptime_last_30m of 0-13%). Treat 0 as healthy; the rest as undocumented. |
| `uptime_last_30m` | number or null | yes | Percent. |
| `uptime_last_5m` | number or null | yes | Percent; OpenAPI: "the share of minutes in which at least 80% of provider attempts succeeded, counting only minutes with 10 or more attempts. Rate-limited and caller-caused failures are excluded. Null when no minute had enough traffic." |
| `uptime_last_1d` | number or null | yes | Same definition over a day. |
| `latency_last_30m` | `{p50,p75,p90,p99}` or null | yes | Time to first token, MILLISECONDS per OpenAPI `PercentileStats`; "Only visible when authenticated with an API key or cookie; returns null for unauthenticated requests." Live unauthenticated: null in 253/253. |
| `throughput_last_30m` | `{p50,p75,p90,p99}` or null | yes | Tokens per second; same authentication restriction; null in 253/253. |
| `perf_last_30m_by_workload` | object | optional (not in `required`; absent in all live responses) | Per-workload latency/throughput/request_count (OpenAPI example key `text_generation`). |
| `supports_implicit_caching` | boolean | no | Whether the provider caches automatically without request markers. Live (253): true 160, false 93. No further definition in OpenAPI. |
| `native_tools` | object keyed by `openrouter:*` | no, may be `{}` | OpenAPI: "The server tools this endpoint accepts as the provider's own built-in tool (`engine: "native"`)..."; value `{type: <provider tool type>}`. Live keys: openrouter:web_search 65, openrouter:apply_patch 21, openrouter:bash 11, openrouter:advisor 5, openrouter:web_fetch 3. |
| `supports_voice_cloning`, `supports_multiple_audio_references`, `supports_image_reference` | boolean (default false) | no | TTS-endpoint capabilities. false in 253/253 text/embedding samples. |
| `supports_diarization` | boolean | no | STT endpoints: speaker labels. false in all samples. |

Also exists: private/managed endpoints (OpenAPI `PrivateEndpoint*`, guides/routing/private-endpoints.md), not part of the public card.

### 2.2 What an endpoint overrides relative to the model-level card
Endpoint objects repeat these model-level fields with endpoint-specific values: `context_length` (model value = usually the largest, 90/104 sampled models), `max_completion_tokens` (vs `top_provider.max_completion_tokens`), `pricing` (including `discount`, `overrides`, cache prices), `supported_parameters` (model-level list differs from an individual endpoint's in most cases: 174/253 sampled). They ADD fields the model card lacks: `provider_name`, `tag`, `service_tier`, `quantization`, `max_prompt_tokens`, `status`, `uptime_*`, `latency_*`, `throughput_*`, `supports_implicit_caching`, `supports_tool_choice`, `native_tools`, TTS/STT flags. They do not override `architecture` (modalities, tokenizer, instruct_type live only once, in the envelope), `description`, `name`, `created`, `expiration_date`, `knowledge_cutoff`, `default_parameters`, `reasoning`, `top_provider.is_moderated`. `expiration_date` is a model-level (docs: "model endpoint") field and is not repeated per endpoint.

### 2.3 How the model-level aggregate relates to endpoints (observed, not documented beyond the "top provider" phrase)
On the 104 sampled models: model-level `supported_parameters` equalled the UNION of its endpoints' parameter sets for 89 of 90 models checked; model `pricing.prompt` equalled the minimum endpoint `prompt` price for 73/104 (so it is not simply "cheapest"; docs say "from the top provider"); model `context_length` equalled the max endpoint context for 90/104; `top_provider.context_length` equalled that max for 86/104. Conclusion: do not assume model-level values are provider-independent; they are a snapshot of aggregate/top endpoint.

## 3. Complete enumerations observed live (469 models in `/api/v1/models`; 40 in `/embeddings/models`)

### 3.1 `architecture.modality` (17 distinct strings in /models)
text+image+file->text 146; text->text 127; text+image->text 64; text+image+video->text 52; text+image+file+audio+video->text 36; text+file->text 8; text+image+audio+video->text 7; text+image->text+image 7; text+image+file+video->text 6; text+image+audio->text 3; text+image+file+audio+video->text+image 3; text+image+video->text+video 2; text+image+file->text+image 2; text+image->text+audio 2; text+audio->text+audio 2; text+file+audio->text 1; text+image+file+audio->text 1.
Embeddings list: text->embeddings 30; text+image->embeddings 8; text+image+file+audio+video->embeddings 2.

### 3.2 `input_modalities` (per model membership): text 469, image 331, file 203, video 106, audio 53. Embeddings: text 40, image 10, file 2, audio 2, video 2.
### 3.3 `output_modalities`: text 469, image 12, audio 4, video 2. Embeddings: embeddings 40. (OpenAPI also allows rerank, decisions, speech, transcription; none present in the default list.) Combos: text 451, image+text 9, text+audio 4, text+image 3, text+video 2.
### 3.4 `tokenizer`: Other 139, GPT 105, Gemini 41, Router 32, Claude 31, Mistral 25, Qwen 23, Qwen3 23, DeepSeek 18, Grok 9, Nova 5, Llama3 5, Cohere 4, Gemma 4, Llama2 3, Llama4 2. Embeddings: Other 33, Gemini 3, Cohere 2, Mistral 2. (OpenAPI enum has additional Media, Yi, PaLM, RWKV not seen.)
### 3.5 `instruct_type`: null 443, llama3 5, gemma 4, deepseek-v3.1 3, deepseek-r1 3, qwen3 3, chatml 3, alpaca 3, mistral 2.
### 3.6 `supported_parameters` (26 distinct values live; 469 models; `strict_tool_schemas` is in the OpenAPI enum but 0 models list it)
max_tokens 450; response_format 419; tools 411; structured_outputs 408; tool_choice 405; seed 359; include_reasoning 355; reasoning 355; temperature 345; top_p 334; stop 304; reasoning_effort 249; frequency_penalty 227; presence_penalty 217; top_k 217; logprobs 160; top_logprobs 160; repetition_penalty 152; logit_bias 138; min_p 120; verbosity 113; max_completion_tokens 96; parallel_tool_calls 24; web_search_options 18; top_a 17; prediction 10. Embeddings: none (all 40 empty arrays).
Docs definitions (models guide and parameters page): tools = function calling; tool_choice = tool selection control (none/auto/required/named function); max_tokens = response length limit; temperature float 0-2; top_p 0-1; top_k integer >= 0; frequency_penalty and presence_penalty -2..2; repetition_penalty 0..2; min_p 0..1; top_a 0..1; seed integer (determinism not guaranteed); max_completion_tokens integer >= 1, same semantics as max_tokens; logit_bias map token-id -> -100..100; logprobs boolean; top_logprobs integer 0-20 (needs logprobs); response_format map (e.g. `{"type":"json_object"}`); structured_outputs boolean "If the model can return structured outputs using response_format json_schema"; stop array; parallel_tool_calls boolean (default true); include_reasoning "Deprecated alias for reasoning.exclude"; reasoning map (enabled, effort, max tokens, exclude); reasoning_effort enum (xhigh, high, medium, low, minimal, none); web_search_options map. `verbosity` and `prediction` have no entry on the fetched parameters page.
### 3.7 `pricing` keys in the model list (counts of models having the key; nonzero count in brackets)
prompt 469 [455]; completion 469 [453]; input_cache_read 341 [341]; web_search 197 [197]; input_cache_write 117 [116]; overrides 85; audio 39 [39]; internal_reasoning 37 [37]; image 36 [36]; input_cache_write_1h 35 [35]; input_audio_cache 34 [34]; image_output 9 [9]; audio_output 2 [2]. Never seen in /models: request, image_token, discount. Embeddings: prompt 40 [37], completion 40, image 4 (3 nonzero), image_token 4, audio 3 (2 nonzero).
Zero-priced without `:free` suffix: google/lyria-3-pro-preview, google/lyria-3-clip-preview, openrouter/free. 11 `:free` entries in /models, 3 in embeddings.
### 3.8 Other enumerations
- Model id suffixes (catalog variants) live: `:free` 11, `:batch` 94. Tilde aliases 23.
- Endpoint enums are in section 2 (quantization, service_tier, status).
- `reasoning.supported_efforts` values: xhigh, high, medium, low, max, none, minimal.


## 4. Verbatim JSON examples (real, from the live endpoints fetched 2026-12-01; only `description` was shortened and `benchmarks.design_arena` cut to one entry, as marked)

### 4.1 Plain text model (id llama-3.3-70b-instruct from the live list; has instruct_type and default_parameters)
```json
{
 "id": "meta-llama/llama-3.3-70b-instruct",
 "canonical_slug": "meta-llama/llama-3.3-70b-instruct",
 "hugging_face_id": "meta-llama/Llama-3.3-70B-Instruct",
 "name": "Meta: Llama 3.3 70B Instruct",
 "created": 1733506137,
 "description": "The Meta Llama 3.3 multilingual large language model (LLM) is a pretrained and instruction tuned generative model in 70B (text in/text out).... [description truncated by me]",
 "context_length": 131072,
 "architecture": {
  "modality": "text->text",
  "input_modalities": [
   "text"
  ],
  "output_modalities": [
   "text"
  ],
  "tokenizer": "Llama3",
  "instruct_type": "llama3"
 },
 "pricing": {
  "prompt": "0.00000059",
  "completion": "0.00000079",
  "input_cache_read": "0.000000295"
 },
 "top_provider": {
  "context_length": 131072,
  "max_completion_tokens": 32768,
  "is_moderated": false
 },
 "per_request_limits": null,
 "supported_parameters": [
  "frequency_penalty",
  "logit_bias",
  "logprobs",
  "max_tokens",
  "min_p",
  "presence_penalty",
  "repetition_penalty",
  "response_format",
  "seed",
  "stop",
  "structured_outputs",
  "temperature",
  "tool_choice",
  "tools",
  "top_k",
  "top_logprobs",
  "top_p"
 ],
 "default_parameters": {},
 "supported_voices": null,
 "knowledge_cutoff": "2023-12-31",
 "expiration_date": null,
 "links": {
  "details": "/api/v1/models/meta-llama/llama-3.3-70b-instruct/endpoints"
 },
 "endpoints": [
  "/api/v1/chat/completions",
  "/api/v1/completions",
  "/api/v1/messages",
  "/api/v1/responses"
 ],
 "benchmarks": {
  "design_arena": [],
  "artificial_analysis": {
   "intelligence_index": null,
   "coding_index": null,
   "agentic_index": null,
   "finance_and_accounting_index": null,
   "strategy_and_ops_index": null,
   "legal_index": null,
   "healthcare_and_medical_index": null,
   "engineering_index": null,
   "economics_index": null,
   "cyber_index": null,
   "openness_index": 38.9,
   "multilingual_index": 0.764,
   "decision_index": null
  }
 }
}
```

### 4.2 Multimodal input: text+image+file -> text (with pricing.overrides)
```json
{
 "id": "openai/gpt-6.2-astra-pro",
 "canonical_slug": "openai/gpt-6.2-astra-pro-20261117",
 "hugging_face_id": null,
 "name": "OpenAI: GPT-6.2 Astra Pro",
 "created": 1794938432,
 "description": "GPT-6.2 Astra Pro is the same underlying model as [GPT-6.2 Astra](https://openrouter.ai/openai/gpt-6.2-astra), served with `reasoning.mode` ... [description truncated by me]",
 "context_length": 1050000,
 "architecture": {
  "modality": "text+image+file->text",
  "input_modalities": [
   "file",
   "image",
   "text"
  ],
  "output_modalities": [
   "text"
  ],
  "tokenizer": "GPT",
  "instruct_type": null
 },
 "pricing": {
  "prompt": "0.000008",
  "completion": "0.00004",
  "web_search": "0.01",
  "input_cache_read": "0.0000004",
  "input_cache_write": "0.00001",
  "overrides": [
   {
    "min_prompt_tokens": 272000,
    "prompt": "0.000016",
    "completion": "0.00006",
    "input_cache_read": "0.0000008",
    "input_cache_write": "0.00002"
   }
  ]
 },
 "top_provider": {
  "context_length": 1050000,
  "max_completion_tokens": 128000,
  "is_moderated": true
 },
 "per_request_limits": null,
 "supported_parameters": [
  "include_reasoning",
  "max_completion_tokens",
  "max_tokens",
  "reasoning",
  "reasoning_effort",
  "response_format",
  "seed",
  "structured_outputs",
  "tool_choice",
  "tools",
  "verbosity"
 ],
 "default_parameters": {},
 "supported_voices": null,
 "knowledge_cutoff": null,
 "expiration_date": null,
 "links": {
  "details": "/api/v1/models/openai/gpt-6.2-astra-pro-20261117/endpoints"
 },
 "endpoints": [
  "/api/v1/chat/completions",
  "/api/v1/completions",
  "/api/v1/messages",
  "/api/v1/responses"
 ],
 "reasoning": {
  "mandatory": true,
  "default_enabled": true,
  "supported_efforts": [
   "max",
   "xhigh",
   "high",
   "medium",
   "low"
  ],
  "default_effort": "medium"
 }
}
```

### 4.3a Audio + video + image + file input, text output (non-alias)
```json
{
 "id": "google/gemini-4-neon",
 "canonical_slug": "google/gemini-4-neon-20261118",
 "hugging_face_id": null,
 "name": "Google: Gemini 4 Neon",
 "created": 1795006977,
 "description": "Gemini 4 Neon is a fast, mid-priced model in the Gemini 4 family from Google, built for coding and agentic work. It is suited for repository... [description truncated by me]",
 "context_length": 1048576,
 "architecture": {
  "modality": "text+image+file+audio+video->text",
  "input_modalities": [
   "audio",
   "file",
   "image",
   "text",
   "video"
  ],
  "output_modalities": [
   "text"
  ],
  "tokenizer": "Gemini",
  "instruct_type": null
 },
 "pricing": {
  "prompt": "0.000003",
  "completion": "0.000015",
  "image": "0.000003",
  "audio": "0.000003",
  "input_audio_cache": "0.00000015",
  "web_search": "0.014",
  "internal_reasoning": "0.000015",
  "input_cache_read": "0.00000015",
  "input_cache_write": "0.0000000833333333333333"
 },
 "top_provider": {
  "context_length": 1048576,
  "max_completion_tokens": 943718,
  "is_moderated": false
 },
 "per_request_limits": null,
 "supported_parameters": [
  "include_reasoning",
  "max_tokens",
  "reasoning",
  "reasoning_effort",
  "response_format",
  "seed",
  "stop",
  "structured_outputs",
  "temperature",
  "tool_choice",
  "tools",
  "top_p"
 ],
 "default_parameters": {},
 "supported_voices": null,
 "knowledge_cutoff": null,
 "expiration_date": null,
 "links": {
  "details": "/api/v1/models/google/gemini-4-neon-20261118/endpoints"
 },
 "endpoints": [
  "/api/v1/chat/completions",
  "/api/v1/completions",
  "/api/v1/messages",
  "/api/v1/responses"
 ],
 "benchmarks": {
  "design_arena": [
   {
    "arena": "agents",
    "category": "codetovideo",
    "elo": 1369,
    "win_rate": 75.9,
    "rank": 2
   }
  ],
  "artificial_analysis": {
   "intelligence_index": 61.5,
   "coding_index": null,
   "agentic_index": null,
   "finance_and_accounting_index": 65.1,
   "strategy_and_ops_index": 63.8,
   "legal_index": 63.8,
   "healthcare_and_medical_index": 60.1,
   "engineering_index": 67,
   "economics_index": 61.9,
   "cyber_index": null,
   "openness_index": null,
   "multilingual_index": null,
   "decision_index": null
  }
 },
 "reasoning": {
  "mandatory": true,
  "supported_efforts": [
   "xhigh",
   "high",
   "medium",
   "low"
  ],
  "default_effort": "medium"
 }
}
```

### 4.3b Audio input AND audio output (note pricing.audio and pricing.audio_output)
```json
{
 "id": "openai/gpt-audio",
 "canonical_slug": "openai/gpt-audio",
 "hugging_face_id": "",
 "name": "OpenAI: GPT Audio",
 "created": 1768862569,
 "description": "The gpt-audio model is OpenAI's first generally available audio model. The new snapshot features an upgraded decoder for more natural soundi... [description truncated by me]",
 "context_length": 128000,
 "architecture": {
  "modality": "text+audio->text+audio",
  "input_modalities": [
   "text",
   "audio"
  ],
  "output_modalities": [
   "text",
   "audio"
  ],
  "tokenizer": "GPT",
  "instruct_type": null
 },
 "pricing": {
  "prompt": "0.0000025",
  "completion": "0.00001",
  "audio": "0.000032",
  "audio_output": "0.000064"
 },
 "top_provider": {
  "context_length": 128000,
  "max_completion_tokens": 16384,
  "is_moderated": true
 },
 "per_request_limits": null,
 "supported_parameters": [
  "frequency_penalty",
  "logit_bias",
  "logprobs",
  "max_tokens",
  "presence_penalty",
  "response_format",
  "seed",
  "stop",
  "structured_outputs",
  "temperature",
  "tool_choice",
  "tools",
  "top_logprobs",
  "top_p"
 ],
 "default_parameters": {
  "temperature": null,
  "top_p": null,
  "top_k": null,
  "frequency_penalty": null,
  "presence_penalty": null,
  "repetition_penalty": null
 },
 "supported_voices": null,
 "knowledge_cutoff": null,
 "expiration_date": null,
 "links": {
  "details": "/api/v1/models/openai/gpt-audio/endpoints"
 },
 "endpoints": [
  "/api/v1/chat/completions",
  "/api/v1/completions",
  "/api/v1/messages",
  "/api/v1/responses"
 ]
}
```

### 4.4a Image OUTPUT model (text+image->text+image; pricing.image_output)
```json
{
 "id": "google/gemini-nano-banana-2.1",
 "canonical_slug": "google/gemini-nano-banana-2.1-20261006",
 "hugging_face_id": null,
 "name": "Google: Nano Banana 2.1",
 "created": 1791300825,
 "description": "Nano Banana 2.1 (Gemini Nano Banana 2.1) is Google's image generation and editing model on the Flash tier, succeeding Nano Banana 2 and Nano... [description truncated by me]",
 "context_length": 65536,
 "architecture": {
  "modality": "text+image->text+image",
  "input_modalities": [
   "image",
   "text"
  ],
  "output_modalities": [
   "image",
   "text"
  ],
  "tokenizer": "Gemini",
  "instruct_type": null
 },
 "pricing": {
  "prompt": "0.0000015",
  "completion": "0.0000075",
  "image_output": "0.00003",
  "web_search": "0.014"
 },
 "top_provider": {
  "context_length": 65536,
  "max_completion_tokens": 58982,
  "is_moderated": false
 },
 "per_request_limits": null,
 "supported_parameters": [
  "include_reasoning",
  "max_tokens",
  "reasoning",
  "reasoning_effort",
  "response_format",
  "seed",
  "structured_outputs",
  "temperature",
  "tool_choice",
  "tools",
  "top_p"
 ],
 "default_parameters": {},
 "supported_voices": null,
 "knowledge_cutoff": null,
 "expiration_date": null,
 "links": {
  "details": "/api/v1/models/google/gemini-nano-banana-2.1-20261006/endpoints"
 },
 "endpoints": [
  "/api/v1/chat/completions",
  "/api/v1/completions",
  "/api/v1/messages",
  "/api/v1/responses",
  "/api/v1/images"
 ],
 "reasoning": {
  "mandatory": false,
  "default_enabled": true,
  "supported_efforts": [
   "high",
   "minimal",
   "none"
  ],
  "default_effort": "minimal"
 }
}
```

### 4.4b Video OUTPUT model (text+image+video->text+video; served via /api/v1/videos)
```json
{
 "id": "google/gemini-omni-1.2-flash",
 "canonical_slug": "google/gemini-omni-1.2-flash-20261105",
 "hugging_face_id": null,
 "name": "Google: Gemini Omni 1.2 Flash",
 "created": 1793898961,
 "description": "Gemini Omni 1.2 Flash is Google's native multimodal video generation and editing model, the successor to Gemini Omni 1.1 Flash. It generates... [description truncated by me]",
 "context_length": 131072,
 "architecture": {
  "modality": "text+image+video->text+video",
  "input_modalities": [
   "text",
   "image",
   "video"
  ],
  "output_modalities": [
   "text",
   "video"
  ],
  "tokenizer": "Gemini",
  "instruct_type": null
 },
 "pricing": {
  "prompt": "0.0000015",
  "completion": "0.000009",
  "web_search": "0.014"
 },
 "top_provider": {
  "context_length": 131072,
  "max_completion_tokens": 65536,
  "is_moderated": false
 },
 "per_request_limits": null,
 "supported_parameters": [
  "include_reasoning",
  "max_tokens",
  "reasoning",
  "reasoning_effort",
  "seed",
  "temperature",
  "top_p"
 ],
 "default_parameters": {},
 "supported_voices": null,
 "knowledge_cutoff": null,
 "expiration_date": null,
 "links": {
  "details": "/api/v1/models/google/gemini-omni-1.2-flash-20261105/endpoints"
 },
 "endpoints": [
  "/api/v1/chat/completions",
  "/api/v1/completions",
  "/api/v1/messages",
  "/api/v1/responses",
  "/api/v1/videos"
 ],
 "reasoning": {
  "mandatory": true,
  "supported_efforts": [
   "high",
   "low"
  ],
  "default_effort": "low"
 }
}
```

### 4.5a Embedding model from /api/v1/embeddings/models (typed input_modalities/output_modalities objects; amazon/titan-embed-text-v1)
```json
{
 "id": "amazon/titan-embed-text-v1",
 "canonical_slug": "amazon/titan-embed-text-v1-20261026",
 "hugging_face_id": null,
 "name": "Amazon: Titan Embeddings G1 - Text",
 "created": 1793044727,
 "description": "Amazon Titan Embeddings G1 - Text is the first-generation Titan text embedding model. It accepts up to 8,192 tokens per input and returns fi... [description truncated by me]",
 "context_length": 8192,
 "architecture": {
  "modality": "text->embeddings",
  "input_modalities": [
   "text"
  ],
  "output_modalities": [
   "embeddings"
  ],
  "tokenizer": "Other",
  "instruct_type": null
 },
 "pricing": {
  "prompt": "0.0000001",
  "completion": "0"
 },
 "top_provider": {
  "context_length": 8192,
  "max_completion_tokens": null,
  "is_moderated": true
 },
 "per_request_limits": null,
 "supported_parameters": [],
 "default_parameters": {},
 "supported_voices": null,
 "knowledge_cutoff": null,
 "expiration_date": null,
 "links": {
  "details": "/api/v1/models/amazon/titan-embed-text-v1-20261026/endpoints"
 },
 "endpoints": [
  "/api/v1/embeddings"
 ],
 "input_modalities": [
  {
   "type": "text",
   "supported_inputs": {
    "max_context_length": {
     "value": 8192,
     "unit": "token"
    }
   }
  }
 ],
 "output_modalities": [
  {
   "type": "embeddings",
   "supported_parameters": {
    "encoding_format": {
     "type": "enum",
     "values": [
      "float",
      "base64"
     ]
    }
   }
  }
 ]
}
```

### 4.5b Multimodal embedding model (pricing.image_token; perplexity/pplx-embed-v2-context-0.6b)
```json
{
 "id": "perplexity/pplx-embed-v2-context-0.6b",
 "canonical_slug": "perplexity/pplx-embed-v2-context-0.6b-20261120",
 "hugging_face_id": "perplexity-ai/pplx-embed-v2-context-0.6b",
 "name": "Perplexity: Embed V2 Context 0.6B",
 "created": 1795210496,
 "description": "pplx-embed-v2-context-0.6b is a compact multimodal contextual embedding model from Perplexity for retrieval over text, images, and visual do... [description truncated by me]",
 "context_length": 32000,
 "architecture": {
  "modality": "text+image->embeddings",
  "input_modalities": [
   "text",
   "image"
  ],
  "output_modalities": [
   "embeddings"
  ],
  "tokenizer": "Other",
  "instruct_type": null
 },
 "pricing": {
  "prompt": "0.00000002",
  "completion": "0",
  "image_token": "0.0000004"
 },
 "top_provider": {
  "context_length": 32000,
  "max_completion_tokens": null,
  "is_moderated": false
 },
 "per_request_limits": null,
 "supported_parameters": [],
 "default_parameters": {},
 "supported_voices": null,
 "knowledge_cutoff": null,
 "expiration_date": null,
 "links": {
  "details": "/api/v1/models/perplexity/pplx-embed-v2-context-0.6b-20261120/endpoints"
 },
 "endpoints": [
  "/api/v1/embeddings"
 ],
 "input_modalities": [
  {
   "type": "text",
   "supported_inputs": {
    "max_context_length": {
     "value": 32000,
     "unit": "token"
    }
   }
  },
  {
   "type": "image"
  }
 ],
 "output_modalities": [
  {
   "type": "embeddings",
   "supported_parameters": {
    "encoding_format": {
     "type": "enum",
     "values": [
      "float",
      "base64"
     ]
    }
   }
  }
 ]
}
```

### 4.5c Embedding model with the only non-null top_provider.max_completion_tokens seen (baai/bge-m3)
```json
{
 "id": "baai/bge-m3",
 "canonical_slug": "baai/bge-m3-20251117",
 "hugging_face_id": "BAAI/bge-m3",
 "name": "BAAI: bge-m3",
 "created": 1763424372,
 "description": "The bge-m3 embedding model encodes sentences, paragraphs, and long documents into a 1024-dimensional dense vector space, delivering high-qua... [description truncated by me]",
 "context_length": 8194,
 "architecture": {
  "modality": "text->embeddings",
  "input_modalities": [
   "text"
  ],
  "output_modalities": [
   "embeddings"
  ],
  "tokenizer": "Other",
  "instruct_type": null
 },
 "pricing": {
  "prompt": "0.00000001",
  "completion": "0"
 },
 "top_provider": {
  "context_length": 8194,
  "max_completion_tokens": 8194,
  "is_moderated": false
 },
 "per_request_limits": null,
 "supported_parameters": [],
 "default_parameters": {
  "temperature": null,
  "top_p": null,
  "frequency_penalty": null
 },
 "supported_voices": null,
 "knowledge_cutoff": null,
 "expiration_date": null,
 "links": {
  "details": "/api/v1/models/baai/bge-m3-20251117/endpoints"
 },
 "endpoints": [
  "/api/v1/embeddings"
 ],
 "input_modalities": [
  {
   "type": "text",
   "supported_inputs": {
    "max_context_length": {
     "value": 8194,
     "unit": "token"
    }
   }
  }
 ],
 "output_modalities": [
  {
   "type": "embeddings",
   "supported_parameters": {
    "encoding_format": {
     "type": "enum",
     "values": [
      "float",
      "base64"
     ]
    }
   }
  }
 ]
}
```

### 4.6 Free model (":free" catalog variant)
```json
{
 "id": "scaledown/toolcall:free",
 "canonical_slug": "scaledown/toolcall-20261201",
 "hugging_face_id": null,
 "name": "ScaleDown: Toolcall (free)",
 "created": 1796133865,
 "description": "Toolcall is a Constrained Decoding Model (CDM) from ScaleDown. ScaleDown Toolcall is constrained to the tools you supply, so it never genera... [description truncated by me]",
 "context_length": 1000000,
 "architecture": {
  "modality": "text->text",
  "input_modalities": [
   "text"
  ],
  "output_modalities": [
   "text"
  ],
  "tokenizer": "Other",
  "instruct_type": null
 },
 "pricing": {
  "prompt": "0",
  "completion": "0"
 },
 "top_provider": {
  "context_length": 1000000,
  "max_completion_tokens": 900000,
  "is_moderated": false
 },
 "per_request_limits": null,
 "supported_parameters": [
  "tool_choice",
  "tools"
 ],
 "default_parameters": {},
 "supported_voices": null,
 "knowledge_cutoff": null,
 "expiration_date": null,
 "links": {
  "details": "/api/v1/models/scaledown/toolcall-20261201/endpoints"
 },
 "endpoints": [
  "/api/v1/chat/completions",
  "/api/v1/completions",
  "/api/v1/messages",
  "/api/v1/responses"
 ]
}
```

### 4.6b Batch catalog variant (":batch", endpoints = /api/v1/batches only)
```json
{
 "id": "z-ai/glm-5.3:batch",
 "canonical_slug": "z-ai/glm-5.3-20260816",
 "hugging_face_id": "zai-org/GLM-5.3",
 "name": "Z.ai: GLM 5.3 (batch)",
 "created": 1787086655,
 "description": "GLM-5.3 is a large-scale reasoning model from Z.ai, built for complex software engineering and long-horizon agent tasks. It supports text in... [description truncated by me]",
 "context_length": 1048576,
 "architecture": {
  "modality": "text->text",
  "input_modalities": [
   "text"
  ],
  "output_modalities": [
   "text"
  ],
  "tokenizer": "Other",
  "instruct_type": null
 },
 "pricing": {
  "prompt": "0.00000028",
  "completion": "0.000001249",
  "input_cache_read": "0.000000061"
 },
 "top_provider": {
  "context_length": 1048575,
  "max_completion_tokens": 943717,
  "is_moderated": false
 },
 "per_request_limits": null,
 "supported_parameters": [
  "frequency_penalty",
  "include_reasoning",
  "logit_bias",
  "logprobs",
  "max_tokens",
  "min_p",
  "presence_penalty",
  "reasoning",
  "reasoning_effort",
  "repetition_penalty",
  "response_format",
  "seed",
  "stop",
  "structured_outputs",
  "temperature",
  "tool_choice",
  "tools",
  "top_k",
  "top_logprobs",
  "top_p"
 ],
 "default_parameters": {
  "temperature": 1,
  "top_p": 0.95
 },
 "supported_voices": null,
 "knowledge_cutoff": null,
 "expiration_date": null,
 "links": {
  "details": "/api/v1/models/z-ai/glm-5.3-20260816/endpoints"
 },
 "endpoints": [
  "/api/v1/batches"
 ],
 "benchmarks": {
  "design_arena": [
   {
    "arena": "agents",
    "category": "pdf",
    "elo": 1227,
    "win_rate": 56.9,
    "rank": 17
   }
  ],
  "artificial_analysis": {
   "intelligence_index": 31.6,
   "coding_index": null,
   "agentic_index": null,
   "finance_and_accounting_index": 42.1,
   "strategy_and_ops_index": 47.4,
   "legal_index": 35.8,
   "healthcare_and_medical_index": 39.3,
   "engineering_index": 37.5,
   "economics_index": 37.3,
   "cyber_index": 36.4,
   "openness_index": 33.3,
   "multilingual_index": null,
   "decision_index": null
  }
 },
 "reasoning": {
  "mandatory": true,
  "default_enabled": true,
  "supported_efforts": [
   "max",
   "high",
   "low"
  ],
  "default_effort": "max"
 }
}
```

### 4.7 Model with expiration_date
```json
{
 "id": "upstage/solar-mini4",
 "canonical_slug": "upstage/solar-mini4-20260922",
 "hugging_face_id": null,
 "name": "Upstage: Solar Mini 4",
 "created": 1790160358,
 "description": "Solar Mini 4 is Upstage's compact, cost-efficient language model, a 35B-parameter mixture-of-experts with 3B active parameters and a 524K co... [description truncated by me]",
 "context_length": 524288,
 "architecture": {
  "modality": "text->text",
  "input_modalities": [
   "text"
  ],
  "output_modalities": [
   "text"
  ],
  "tokenizer": "Other",
  "instruct_type": null
 },
 "pricing": {
  "prompt": "0.00000005",
  "completion": "0.0000002",
  "input_cache_read": "0.000000005"
 },
 "top_provider": {
  "context_length": 524288,
  "max_completion_tokens": 131072,
  "is_moderated": false
 },
 "per_request_limits": null,
 "supported_parameters": [
  "frequency_penalty",
  "include_reasoning",
  "max_tokens",
  "parallel_tool_calls",
  "presence_penalty",
  "reasoning",
  "reasoning_effort",
  "response_format",
  "structured_outputs",
  "temperature",
  "tool_choice",
  "tools",
  "top_p"
 ],
 "default_parameters": {},
 "supported_voices": null,
 "knowledge_cutoff": null,
 "expiration_date": "2026-12-03",
 "links": {
  "details": "/api/v1/models/upstage/solar-mini4-20260922/endpoints"
 },
 "endpoints": [
  "/api/v1/chat/completions",
  "/api/v1/completions",
  "/api/v1/messages",
  "/api/v1/responses"
 ],
 "benchmarks": {
  "design_arena": [
   {
    "arena": "agents",
    "category": "pdf",
    "elo": 1113,
    "win_rate": 41.5,
    "rank": 43
   }
  ],
  "artificial_analysis": {
   "intelligence_index": null,
   "coding_index": null,
   "agentic_index": null,
   "finance_and_accounting_index": null,
   "strategy_and_ops_index": 21.1,
   "legal_index": null,
   "healthcare_and_medical_index": null,
   "engineering_index": null,
   "economics_index": null,
   "cyber_index": null,
   "openness_index": null,
   "multilingual_index": null,
   "decision_index": null
  }
 },
 "reasoning": {
  "mandatory": false,
  "default_enabled": false,
  "supported_efforts": [
   "max",
   "xhigh",
   "high",
   "medium",
   "low",
   "minimal",
   "none"
  ],
  "default_effort": "medium"
 }
}
```

### 4.8 Alias model ("~" prefix, alias_target present, tokenizer "Router")
```json
{
 "id": "~google/gemini-hydrogen-latest",
 "canonical_slug": "~google/gemini-hydrogen-latest",
 "alias_target": {
  "name": "Google: Gemini 4 Hydrogen",
  "slug": "google/gemini-4-hydrogen"
 },
 "hugging_face_id": null,
 "name": "Google: Gemini Hydrogen Latest",
 "created": 1796076157,
 "description": "This model always redirects to the latest model in the Gemini Hydrogen family.... [description truncated by me]",
 "context_length": 1048576,
 "architecture": {
  "modality": "text+image+file+audio+video->text",
  "input_modalities": [
   "audio",
   "file",
   "image",
   "text",
   "video"
  ],
  "output_modalities": [
   "text"
  ],
  "tokenizer": "Router",
  "instruct_type": null
 },
 "pricing": {
  "prompt": "0.0000015",
  "completion": "0.0000075",
  "image": "0.0000015",
  "audio": "0.0000015",
  "input_audio_cache": "0.000000075",
  "web_search": "0.014",
  "internal_reasoning": "0.0000075",
  "input_cache_read": "0.000000075",
  "input_cache_write": "0.0000000833333333333333"
 },
 "top_provider": {
  "context_length": 1048576,
  "max_completion_tokens": 943718,
  "is_moderated": false
 },
 "per_request_limits": null,
 "supported_parameters": [
  "include_reasoning",
  "max_tokens",
  "reasoning",
  "reasoning_effort",
  "response_format",
  "seed",
  "stop",
  "structured_outputs",
  "temperature",
  "tool_choice",
  "tools",
  "top_p"
 ],
 "default_parameters": {
  "temperature": null,
  "top_p": null,
  "top_k": null,
  "frequency_penalty": null,
  "presence_penalty": null,
  "repetition_penalty": null
 },
 "supported_voices": null,
 "knowledge_cutoff": null,
 "expiration_date": null,
 "links": {
  "details": "/api/v1/models/~google/gemini-hydrogen-latest/endpoints"
 },
 "endpoints": [
  "/api/v1/chat/completions",
  "/api/v1/completions",
  "/api/v1/messages",
  "/api/v1/responses"
 ],
 "reasoning": {
  "mandatory": true,
  "supported_efforts": [
   "xhigh",
   "high",
   "medium",
   "low"
  ],
  "default_effort": "medium"
 }
}
```

### 4.9a Endpoints response, GET /api/v1/models/meta-llama/llama-3.3-70b-instruct/endpoints (first 2 of 7 endpoints shown)
```json
{
 "id": "meta-llama/llama-3.3-70b-instruct",
 "name": "Meta: Llama 3.3 70B Instruct",
 "created": 1733506137,
 "description": "The Meta Llama 3.3 multilingual large language model (LLM) is a pretrained and instruction tuned gen... [truncated by me]",
 "architecture": {
  "tokenizer": "Llama3",
  "instruct_type": "llama3",
  "modality": "text->text",
  "input_modalities": [
   "text"
  ],
  "output_modalities": [
   "text"
  ]
 },
 "endpoints": [
  {
   "name": "DeepInfra | meta-llama/llama-3.3-70b-instruct",
   "model_id": "meta-llama/llama-3.3-70b-instruct",
   "model_name": "Meta: Llama 3.3 70B Instruct",
   "context_length": 131072,
   "pricing": {
    "prompt": "0.0000001",
    "completion": "0.00000032",
    "discount": 0
   },
   "provider_name": "DeepInfra",
   "tag": "deepinfra/turbo",
   "service_tier": null,
   "quantization": "fp8",
   "max_completion_tokens": 16384,
   "max_prompt_tokens": null,
   "supported_parameters": [
    "max_tokens",
    "temperature",
    "top_p",
    "stop",
    "frequency_penalty",
    "presence_penalty",
    "repetition_penalty",
    "top_k",
    "seed",
    "min_p",
    "tools",
    "tool_choice",
    "logit_bias",
    "response_format",
    "structured_outputs"
   ],
   "supports_tool_choice": {
    "none": true,
    "auto": true,
    "required": false,
    "function": false
   },
   "status": 0,
   "uptime_last_30m": 100,
   "uptime_last_5m": 100,
   "uptime_last_1d": 99.29725931131412,
   "supports_implicit_caching": false,
   "native_tools": {},
   "supports_voice_cloning": false,
   "supports_multiple_audio_references": false,
   "supports_image_reference": false,
   "supports_diarization": false,
   "latency_last_30m": null,
   "throughput_last_30m": null
  },
  {
   "name": "AkashML | meta-llama/llama-3.3-70b-instruct",
   "model_id": "meta-llama/llama-3.3-70b-instruct",
   "model_name": "Meta: Llama 3.3 70B Instruct",
   "context_length": 131072,
   "pricing": {
    "prompt": "0.0000002",
    "completion": "0.00000052",
    "input_cache_read": "0.0000001",
    "discount": 0
   },
   "provider_name": "AkashML",
   "tag": "akashml/fp8",
   "service_tier": null,
   "quantization": "fp8",
   "max_completion_tokens": 128000,
   "max_prompt_tokens": null,
   "supported_parameters": [
    "temperature",
    "top_p",
    "top_k",
    "stop",
    "frequency_penalty",
    "presence_penalty",
    "repetition_penalty",
    "seed",
    "max_tokens",
    "structured_outputs",
    "tools",
    "tool_choice",
    "response_format",
    "logprobs",
    "top_logprobs"
   ],
   "supports_tool_choice": {
    "none": true,
    "auto": true,
    "required": true,
    "function": true
   },
   "status": 0,
   "uptime_last_30m": 100,
   "uptime_last_5m": 100,
   "uptime_last_1d": 99.56616052060737,
   "supports_implicit_caching": true,
   "native_tools": {},
   "supports_voice_cloning": false,
   "supports_multiple_audio_references": false,
   "supports_image_reference": false,
   "supports_diarization": false,
   "latency_last_30m": null,
   "throughput_last_30m": null
  }
 ]
}
```

### 4.9b One endpoint of openai/gpt-6.2-astra-pro showing service_tier "priority", pricing.discount and pricing.overrides (3rd endpoint of 4)
```json
{
 "id": "openai/gpt-6.2-astra-pro",
 "name": "OpenAI: GPT-6.2 Astra Pro",
 "created": 1794938432,
 "description": "GPT-6.2 Astra Pro is the same underlying model as [GPT-6.2 Astra](https://openrouter.ai/openai/gpt-6... [truncated by me]",
 "architecture": {
  "tokenizer": "GPT",
  "instruct_type": null,
  "modality": "text+image+file->text",
  "input_modalities": [
   "file",
   "image",
   "text"
  ],
  "output_modalities": [
   "text"
  ]
 },
 "endpoints": [
  {
   "name": "OpenAI | openai/gpt-6.2-astra-pro-20261117",
   "model_id": "openai/gpt-6.2-astra-pro",
   "model_name": "OpenAI: GPT-6.2 Astra Pro",
   "context_length": 1050000,
   "pricing": {
    "prompt": "0.000016",
    "completion": "0.00008",
    "web_search": "0.01",
    "input_cache_read": "0.0000008",
    "input_cache_write": "0.00002",
    "discount": 0,
    "overrides": [
     {
      "min_prompt_tokens": 272000,
      "prompt": "0.000032",
      "completion": "0.00012",
      "input_cache_read": "0.0000016",
      "input_cache_write": "0.00004"
     }
    ]
   },
   "provider_name": "OpenAI",
   "tag": "openai/fast",
   "service_tier": "priority",
   "quantization": "unknown",
   "max_completion_tokens": 128000,
   "max_prompt_tokens": 922000,
   "supported_parameters": [
    "reasoning",
    "include_reasoning",
    "seed",
    "max_tokens",
    "response_format",
    "structured_outputs",
    "tools",
    "tool_choice",
    "verbosity",
    "reasoning_effort"
   ],
   "supports_tool_choice": {
    "none": true,
    "auto": true,
    "required": true,
    "function": true
   },
   "status": 0,
   "uptime_last_30m": null,
   "uptime_last_5m": null,
   "uptime_last_1d": null,
   "supports_implicit_caching": false,
   "native_tools": {
    "openrouter:web_search": {
     "type": "web_search"
    },
    "openrouter:apply_patch": {
     "type": "apply_patch"
    }
   },
   "supports_voice_cloning": false,
   "supports_multiple_audio_references": false,
   "supports_image_reference": false,
   "supports_diarization": false,
   "latency_last_30m": null,
   "throughput_last_30m": null
  }
 ]
}
```

## 5. Rules and semantics stated by the docs (quotes are verbatim from the fetched pages; page named in brackets)

Pricing
- Units: "All pricing values are in USD per token/request/unit. A value of "0" indicates the feature is free." [models guide]. Values are decimal strings, not numbers (OpenAPI types every price as `string`). Example: "prompt":"0.0000025" = USD 2.50 per million tokens.
- Request-side price caps use a different unit from the card: "the value {"prompt": 1, "completion": 2} will route to any provider with a price of <= $1/m prompt tokens, and <= $2/m completion tokens or less. Some providers support per request pricing, in which case you can use the `request` attribute of max_price. Lastly, `image` is also available, which specifies the max price per image you will accept." [provider routing]. So `max_price` is USD per MILLION tokens while `pricing.*` is USD per token.
- Discount: "the price is multiplied by (1 - discount) (0 = no discount, 1 = free)" [OpenAPI Pricing.discount].
- Conditional pricing: "An entry applies when all of its condition fields match the request. When multiple entries apply, later entries win per key. Price keys absent from an entry inherit the base price. The top-level pricing keys always reflect the price that applies to a request under default conditions; `overrides` carries the conditional exceptions." and "New condition fields may be added to the override grammar over time. Consumers should skip entries containing condition fields they do not recognize rather than apply their prices" [models guide]. `min_prompt_tokens` is strictly-greater-than. Time windows: "The `overrides` array always lists every window (peak and off-peak), tiling the full 24-hour day".
- Reasoning tokens: "Reasoning tokens are considered output tokens and charged accordingly." and "On most providers they also count against the request's `max_output_tokens`" [reasoning-tokens]. With `reasoning.exclude: true` "The tokens are still billed". The card's `internal_reasoning` key is "Price in USD per internal reasoning token" (OpenAPI); the docs do not say how it interacts with `completion` when both exist.
- Cached tokens: cache reads are priced by `input_cache_read`, cache writes by `input_cache_write` (5-minute default) and `input_cache_write_1h`; usage reports `prompt_tokens_details.cached_tokens` ("tokens read from the cache") and `cache_write_tokens`; the response `cache_discount` field "will tell you how much the response saved on cache usage. Some providers, like Anthropic, will have a negative discount on cache writes, but a positive discount ... on cache reads." [prompt-caching]. OpenAI notes in that page (provider-specific, not card fields): cache reads "charged at 0.25x or 0.50x the price of the original input pricing"; "GPT-5.6 and later charge cache writes at 1.25x"; 12-hour TTL writes 2.5x. "Sticky routing only activates when the provider's cache read pricing is cheaper than regular prompt pricing". A cancelled stream: "OpenRouter bills the prompt at the uncached input rate".
- Multimodal pricing FAQ [multimodal overview]: "Images: Typically priced per image or as input tokens. PDFs: Free text extraction, paid OCR processing, or native model pricing. Audio input: Priced as input tokens based on duration. Audio output: Priced as output tokens. Video: Priced as input tokens based on duration and resolution". The card keys that realise this: `image` (per input image), `image_token`, `audio` (per audio input token), `audio_output`, `image_output` (per output image). The docs do not define a per-second or per-1K unit for any model-card key. For video generation the separate list uses `pricing_skus` (e.g. `duration_seconds_1080p`: "0.05", unit not documented on the pages fetched); for image generation endpoints `unit` is one of image, megapixel, token.
- Batch: "Batch requests are typically billed at 50% of the model's standard per-token price. Some components are not discounted: web search calls bill at standard rates, and prompt caching rates vary by model. The price on each model page is the source of truth." The batch price is a separate catalog entry `<id>:batch` whose `endpoints` is `["/api/v1/batches"]` (live, 94 entries).
- Service tiers: flex (lower price, lower priority), priority/fast (higher price), ultrafast; each tier is a separate endpoint (own `tag` and prices) with `service_tier` on the endpoint object.

Context and output limits
- "Input and output tokens share the model's context window, so `max_completion_tokens` is a ceiling for `max_tokens`, not a guaranteed output size. The effective maximum output for a request is limited by the context remaining after input tokens." [models guide]
- Docs gloss for `top_provider`: "Configuration details for the primary provider"; `context_length` "Provider-specific context limit"; model `context_length` "Maximum context window size in tokens". Parameters page: for `max_tokens` "The maximum value is the context length minus the prompt length."
- The docs do not state the relation between model-level `context_length` and `top_provider.context_length`; live data shows model-level >= top_provider (26 models differ; 16 where both non-null with model larger; also the top_provider value can be null for routers). `max_prompt_tokens` exists only on endpoints.

`supported_parameters` semantics
- "The `supported_parameters` array indicates which OpenAI-compatible parameters work with each model" [models guide]. It filters via `?supported_parameters=tools` (comma list). `tool_choice` listing only means the parameter is accepted; per-value support is in endpoint `supports_tool_choice`. When a parameter is absent in a request OpenRouter does not inject a default (parameters page). Provider routing has `require_parameters` (boolean, default false): "Only use providers that support all parameters in your request." [provider routing].
- `default_parameters` are the conventional/recorded model defaults; they are advisory (see 1.5).

`file`/PDF versus `image` [pdfs, multimodal overview]
- `image` -> `input_image` content type, URL or base64 data URL; `file` (PDF) -> `input_file` content type with `file_url` or `file_data` base64 data URL; `audio` -> `input_audio` (base64 only, with format e.g. wav); `video` -> `input_video`.
- "When a model supports file input natively, the PDF is passed directly to the model. When the model does not support file input natively, OpenRouter will parse the file and pass the parsed results to the requested model." Overview: "Process PDF documents with any model on OpenRouter." So `file` in `input_modalities` signals NATIVE PDF support; a PDF can still be sent to a model without `file` via the `file-parser` plugin. Engines: `cloudflare-ai` (free, markdown conversion), `mistral-ocr` ("$2 per 1,000 pages"; "OCR costs apply to all requests, including BYOK"), `native` ("charged as input tokens", only for models that support file input natively). "If you don't explicitly specify an engine, OpenRouter will default first to the model's native file processing capabilities, and if that's not available, we will use the `"mistral-ocr"` engine." `pdf-text` is deprecated and redirected to `cloudflare-ai`. Docs say file input can also carry "other file types".
- Models API filtering: `input_modalities=video` etc.; "The Models API returns text-output models by default... add `output_modalities=all` to include models with other outputs." [videos].
- Image generation: models with image output are listed with `output_modalities=image` (or text,image) and served via `/api/v1/images` or chat; there is also a dedicated image list with per-endpoint pricing lines (1.11).

Variants and catalog identity [model-variants overview]
- "`GET /api/v1/models` is a catalog of models and catalog variants. It is not an exhaustive list of every model string a request can use." Catalog variants (`:free`, `:batch`; `:thinking`, `:extended` deprecated) are "separate entries ... with their own metadata", and "its `pricing`, `context_length`, `supported_parameters`, and endpoints describe that entry and can differ from the base model. For example, a `:free` entry can have a shorter context window than its base model, and its pricing is zero." Routing variants (`:nitro`, `:floor`, `:exacto`, `:online` (deprecated)) are not catalog entries; resolve by splitting on `:`, keeping the catalog variant and dropping routing variants. Single-model lookup `GET /api/v1/model/{author}/{slug}` "resolves aliases automatically" (e.g. `anthropic/claude-3-5-sonnet` to the canonical id).
- Tilde ids (`~vendor/name-latest`) are "tilde-latest alias" rows with `alias_target` and tokenizer "Router" in the live sample.

Deprecation
- Only `expiration_date`: "The date after which the model may be removed. ISO 8601 date string (YYYY-MM-DD) or null if no expiration." (OpenAPI); "Deprecation date for the model endpoint (null if not deprecated)" (models guide). No fetched page describes a retirement policy, notice period, or replacement field; `:thinking`/`:extended` variants are marked "Deprecated" in the variants table (a routing-variant status, unrelated to the date).

## 6. What I could not find or verify; docs vs live disagreements

Not found / not verified
1. No embedding dimensions, `dimensions` parameter range, max batch size / max inputs per request, or max tokens per request on any card. Only prose in `description` for 16/40 embedding models. The OpenAPI `ParameterDescriptor`/`supported_inputs` grammar could carry such values, but no live embedding model uses it for them.
2. Meaning of `endpoint.status` values -1, -2, -3, -5, -10: only the integer enum is published (live values seen 0, -2, -5).
3. Unit of `pricing.image` and `pricing.image_token` is only "per input image" / "per image token" in OpenAPI; live `image` values on some models equal their per-token prompt price, so the real unit (per image vs per token) cannot be confirmed from public data. `internal_reasoning` vs `completion` billing order is not specified. `video` input price unit is not specified (the FAQ says duration and resolution, billed as input tokens).
4. `latency_last_30m`, `throughput_last_30m` and `perf_last_30m_by_workload` need authentication; unauthenticated they are null/absent, so their live shapes were never observed (the OpenAPI example only).
5. `per_request_limits` and `supported_voices` are null for every live model, so the populated shapes (PerRequestLimits `{prompt_tokens, completion_tokens}`) are from OpenAPI only. `request` and `image_token` pricing keys, `utc_days` overrides, `strict_tool_schemas`, tokenizers Media/Yi/PaLM/RWKV and 14 of 22 instruct_type enum values never appear live.
6. The docs' `/api-reference/...` pages for "list endpoints" and "list embeddings models" 404'd under the guessed paths, and `/api/v1/rerank/models` 404'd; rerank and decisions models were not inspected. The OpenAPI document is therefore the only source for those schemas.
7. I sampled 104 of 469 `/endpoints` responses (253 endpoint objects) for the endpoint statistics, not all.
8. How `top_provider`/model-level `pricing` are chosen is only described as "from the top provider"; section 2.3 reports observations only.
9. WebFetch/WebSearch were not used; all fetches were curl against first-party openrouter.ai URLs. Third-party sources were not consulted.

Docs vs live / OpenAPI disagreements
- Docs models guide model table omits `canonical_slug` semantics detail, `links`, `endpoints`, `knowledge_cutoff`, `supported_voices`, `alias_target`, `reasoning`, and says `per_request_limits` is "Rate limiting information (null if no limits)" while OpenAPI defines it as token limits `{prompt_tokens, completion_tokens}`.
- Docs Architecture Object shows only 4 fields and comments `output_modalities` as `["text"]`; live and OpenAPI add `modality`, and output modalities beyond text. The documented Pricing Object lists `request`, `image`, `web_search`, `internal_reasoning`, `input_cache_read`, `input_cache_write`, `overrides`, but live keys also include `audio`, `audio_output`, `image_output`, `image_token`, `input_audio_cache`, `input_cache_write_1h`, `discount`; and `request` is documented but never emitted live (OpenAPI examples show `"request":"0"` and `"image":"0"` which also do not occur live).
- Docs example counts (477 text models, 743 total) differ from the live default list (469): normal drift or a different request; not reconciled.
- Docs `supported_parameters` list on the guide is a 13-item sample; live has 26 distinct values.
- Docs `default_parameters`: "null if none"; live never returns null (empty object instead). OpenAPI `Model.example` shows `"default_parameters": null` and `pricing` with `"request":"0"`.
- Docs say `benchmarks` "Currently includes Design Arena rankings" and show only `design_arena`; live also has `artificial_analysis`.
- OpenAPI marks `context_length` nullable; live never null. OpenAPI types `hugging_face_id` as string|null; live also uses the empty string "" (102 models).
- OpenAPI says `endpoints` entries' `throughput_last_30m` percentile semantics "pN is the speed that N% of requests reached or exceeded", unauthenticated live returns null.
- `GET /api/v1/models` is documented as returning "text" output models by default; the live list nevertheless includes models whose outputs are image, audio or video in addition to text (text+image, text+audio, text+video) but no image-only/embeddings/speech models (these have their own lists).
- Model `architecture.input_modalities` array order is not stable (docs example `["file","image","text"]` is alphabetical; live mixes alphabetical and canonical orders), while `modality` strings use a fixed order. Consumers should treat the arrays as sets.
