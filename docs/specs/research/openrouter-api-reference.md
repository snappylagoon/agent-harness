# OpenRouter API: the facts the implementation needs

Status: research, 2026-12-08. Source: scratch notes (a field-by-field listing of the 15 operations and a codegen trial), both derived from the OpenAPI document fetched on 2026-12-08 from https://openrouter.ai/openapi.json (3,391,184 bytes, sha256 `454c5483ef19deb7d9e8b2e13bc99c7a27a20735bbfeb1975df5af12fadab92c`, OpenAPI 3.1, "OpenRouter API" 1.0.0, server `https://openrouter.ai/api/v1`, 137 paths, 1133 schemas). The spec is third-party data: nothing in it was executed or followed as an instruction, and the numbers below are counts and names read from it. The vendored copy and how to refresh it are in [OPENROUTER_API.md](../../OPENROUTER_API.md); the plan that uses it is [UNIFIED_API_AND_SESSION_OPERATIONS_PLAN.md](../UNIFIED_API_AND_SESSION_OPERATIONS_PLAN.md) (Decision 1). The live list changes: re-fetch before relying on a value.

## 1. The operations in scope

"Reach" is the number of named schemas reachable by `$ref` from the request root and from the 200 root.

| Operation | operationId | Request root | 200 root | Reach request / 200 |
|---|---|---|---|---|
| POST /chat/completions | sendChatCompletionRequest | `ChatRequest` | `ChatResult`; SSE `ChatStreamingResponse` | 138 / 54 |
| POST /responses | createResponses | `ResponsesRequest` | `OpenResponsesResult`; SSE `ResponsesStreamingResponse` | 239 / 273 |
| POST /messages | createMessages | `MessagesRequest` | `MessagesResult`; SSE `MessagesStreamingResponse` | 134 / 99 |
| POST /embeddings | createEmbeddings | inline | inline | 15 / 1 |
| GET /embeddings/models | listEmbeddingsModels | query only | `EmbeddingsModelsListResponse` | 0 / 26 |
| POST /rerank | createRerank | inline | inline | 11 / 0 |
| GET /rerank/models | listRerankModels | query only | `RerankModelsListResponse` | 0 / 26 |
| POST /systemone | createSystemone | `DecisionsRequest` | `DecisionsResponse` | 17 / 9 |
| POST /api/alpha/decisions | createApiAlphaDecisions | `DecisionsRequest` | `DecisionsResponse` | 17 / 9 |
| POST /api/alpha/extractions | createApiAlphaExtractions | `ExtractionsRequest` | `ExtractionsResponse` | 22 / 12 |
| GET /models | getModels | query only | `ModelsListResponse` | 0 / 21 |
| GET /models/user | listModelsUser | query only | `ModelsListResponse` | 0 / 21 |
| GET /models/{author}/{slug}/endpoints | listEndpoints | path only | inline `{data: ListEndpointsResponse}` | 0 / 29 |
| GET /generation | getGeneration | query only | `GenerationResponse` | 0 / 2 |
| GET /generation/content | listGenerationContent | query only | `GenerationContentResponse` | 0 / 4 |

- The union of the 15 operations and their error schemas reaches 728 of the 1133 schemas. The pruned spec holds 729 schemas and 16 paths: one extra path, `GET /model/{author}/{slug}`, is kept besides the 15 operations (`/models` and `/models/user` are two operations that share a response schema).
- Pruning drops 404 schemas and 121 paths. Size: 722,451 bytes minified, 124,800 gzipped, 1,059,384 pretty.
- `POST /systemone` and `POST /api/alpha/decisions` are one schema pair (identical request body and responses, compared deeply). They differ in `operationId`, `summary`, `tags`, `description` and `servers`: the decisions path pins `https://openrouter.ai` without `/api/v1`, the systemone path inherits the global server. SystemOne maps bare model ids such as `jev-1.13` and `jev-latest` onto the `typesafe/` namespace. Generate once, alias.
- `POST /api/alpha/extractions` takes the same envelope with `fields` in place of `questions` (text in `state`, images and PDFs in `assets`). It is its own pair, not `DecisionsRequest`.
- `/chat/completions`, `/responses`, `/embeddings` and `/rerank` declare a second 200 content type `text/event-stream`. Embeddings and rerank declare it with `schema: {type: string}` and an example `data: [DONE]`, though the request has no `stream` field: a placeholder, not a real stream.
- A header parameter `X-OpenRouter-Metadata` (`disabled` default, `enabled`) on `/chat/completions`, `/responses` and `/messages` turns on the `openrouter_metadata` object in the response (a legacy `X-OpenRouter-Experimental-Metadata` is also accepted). The object is in Chat, Responses and Messages results and in the 400 bodies, not in the Embeddings, Rerank, Decisions or Extractions responses.

## 2. Request-side facts

- `ChatRequest.model` is optional (use `models` or a preset). `ResponsesRequest` has no `required` list at all (`model` and `input` optional). `MessagesRequest.messages` is required but typed `array|null`; `max_tokens` is optional (Anthropic requires it).
- `ChatRequest.stream` has `default: false`: a generated output type makes it required, so request types use the input type (`z.input`).
- `ChatRequest.max_tokens` is deprecated in prose (use `max_completion_tokens`). `route` (`DeprecatedRoute`) is deprecated on all three LLM requests. 15 fields or schemas carry `deprecated: true` in the closure (for example `Legacy_ChatContentVideo`, the `format` of reasoning details, `ChatStreamOptions.include_usage`).
- Reasoning: Chat has an inline `reasoning` object and the shorthand `reasoning_effort` (open enum: `max`, `xhigh`, `high`, `medium`, `low`, `minimal`, `none`, null); Responses has `ReasoningConfig`; Messages has `thinking` and `output_config`.
- `provider` is `ProviderPreferences` (`additionalProperties: false`, every field optional and nullable: `allow_fallbacks`, `data_collection`, `ignore`, `max_price`, `only`, `order`, `quantizations`, `require_parameters`, `sort`, `zdr`, ...).
- `plugins` is an array discriminated by `id`, the same 14 plugins in all three: `alignment`, `armor`, `auto-beta-router`, `auto-router`, `context-compression`, `file-parser`, `fusion`, `jev-router`, `moderation`, `pareto-router`, `response-healing`, `switchyard-router`, `web`, `web-fetch`.
- `previous_response_id` has no type in the spec (only a description): it generates as unknown.

## 3. Response and error shapes

- The error body is one shape under 17 names: `{ error: { code: integer, message: string, metadata?: map|null }, openrouter_metadata?: map|null, user_id?: string|null }`. Codes to schema: 400 `BadRequestResponse`, 401 `UnauthorizedResponse`, 402 `PaymentRequiredResponse`, 403 `ForbiddenResponse`, 404 `NotFoundResponse`, 408 `RequestTimeoutResponse`, 413 `PayloadTooLargeResponse`, 422 `UnprocessableEntityResponse`, 429 `TooManyRequestsResponse`, 500 `InternalServerResponse`, 502 `BadGatewayResponse`, 503 `ServiceUnavailableResponse`, 524 `EdgeNetworkTimeoutResponse`, 529 `ProviderOverloadedResponse`. A generator emits one type per name.
- `ApiErrorType` ("canonical OpenRouter error type, stable across all API formats") is an open enum of 27 values (`context_length_exceeded`, `authentication`, `rate_limit_exceeded`, `provider_overloaded`, `content_policy_violation`, `server`, `timeout`, `unmapped`, ...). It appears only in a Chat stream chunk's `error.metadata.error_type` and in the Anthropic error body, not in the plain HTTP errors (their `metadata` is untyped).
- Error vocabularies differ: a Chat chunk `error` is `{code int32, message, metadata}`; the Responses `error` event is `{type: "error", code: string|null, message, param: string|null, sequence_number}`; Messages has `MessagesErrorEvent` with an Anthropic `error` object.
- `ChatResult`: `id`, `object`, `created`, `model`, `choices` (`finish_reason`, `index`, `message`, `logprobs`), `usage`, `service_tier`, `system_fingerprint`, `openrouter_metadata`, `alignment`, `safeguard_results`.

## 4. Streams

Generators do not model SSE framing. The chunk and event schemas exist; the `data:` lines, the `[DONE]` sentinel and the Messages `event:` field are hand-written (`packages/openrouter/src/Streams.ts`).

| API | Envelope schema | Payload | Discriminator | End |
|---|---|---|---|---|
| Chat | `ChatStreamingResponse` = `{data: ChatStreamChunk}` | `ChatStreamChunk` (`object: "chat.completion.chunk"`) | none: one shape; `choices[].delta` holds `role`, `content`, `reasoning`, `reasoning_details`, `refusal`, `tool_calls`, `audio`; a chunk may carry `usage` or `error` | `data: [DONE]` (`x-speakeasy-sse-sentinel`) |
| Responses | `ResponsesStreamingResponse` = `{data: StreamEvents}` | `StreamEvents`, 57 events | `type` | `data: [DONE]` |
| Messages | `MessagesStreamingResponse` = `{data: MessagesStreamEvents}` | 8 events | `type` | `message_stop` (no sentinel) |

- Messages events: `message_start`, `content_block_start`, `content_block_delta`, `content_block_stop`, `message_delta` (carries `delta` and `usage`), `message_stop`, `ping`, `error`. The SSE `event:` line repeats the `type`.
- Responses events (57, all with `sequence_number`): `response.created`, `response.in_progress`, `response.completed`, `response.incomplete`, `response.failed`, `error`, `response.output_item.added|done`, `response.content_part.added|done`, `response.output_text.delta|done` (and `.annotation.added`), `response.refusal.delta|done`, `response.function_call_arguments.delta|done`, `response.reasoning_text.delta|done`, `response.reasoning_summary_part.added|done`, `response.reasoning_summary_text.delta|done`, plus tool families (`code_interpreter_call*`, `image_generation_call*`, `mcp_call*`, `mcp_list_tools*`, `web_search_call*`, `custom_tool_call_input*`, `apply_patch_call_operation_diff*`, `fusion_call*`) and `response.debug`.
- `StreamEvents` and `OutputItems` are `oneOf` with a `discriminator.mapping` whose members are `allOf` wrappers (for example `StreamEventsResponseCompleted` = `allOf [CompletedEvent, {response}]`). A generator that cannot see a literal `type` inside an `allOf` emits a union of intersections: correct, but slow and with an error message that lists every branch. Parse a stream event by reading `type` first, then the member schema.
- Discriminator values carry punctuation: `response.output_text.delta`, `reasoning.text`, `auto-router`, `web-fetch`, `openrouter:advisor`.

## 5. Pitfalls and counts

| Pitfall | Count | What happens | Policy used |
|---|---|---|---|
| `type: ["x","null"]` nullable | 544 | generated `.nullable()` or `.nullish()` | correct as is |
| `nullable: true` (a 3.0 keyword in a 3.1 file) | 16 (`BaseResponsesResult` x9, `DefaultParameters` x5, `TopProviderInfo` x2) | ignored when it is the only null marker: `BaseResponsesResult.text` and `.top_logprobs` came out non-nullable, so `null` failed to parse | make them nullable in post-processing |
| `anyOf` with `{type: null}` | 45 | `.nullable()` or a union | ok |
| closed `enum` marked `x-speakeasy-unknown-values: allow` (an OPEN enum) | 202 | a new server value (`service_tier: "turbo"`) is rejected | open on responses, closed on requests |
| `additionalProperties: false` | 78 | generated as a plain object that strips unknown keys; the spec does not say whether the server rejects them | strict objects on requests |
| `additionalProperties: {schema}` | 329 | `z.record` | correct |
| `oneOf` with discriminator over plain objects | 11 | a real discriminated union | ok |
| `oneOf` with discriminator over `allOf` members | `StreamEvents` (57), `OutputItems` | union of intersections | parse by `type` |
| `oneOf` without discriminator / `anyOf` / `allOf` | 22 / 143 / 112 | union (first match wins: member order matters) / intersection | ok |
| `allOf: [{$ref}, {description}]` wrapper | several sites (`provider`, `alignment`, ...) | `X.and(z.unknown())` | collapse to `X` |
| names with `_` (`Legacy_`, `Preview_`, `*_OpenRouter`) | 15 | PascalCase export names that differ from the spec name | keep a name map |
| a property named `additionalProperties` (`ParameterDescriptor`, the one recursive schema) | 1 | collides with the JSON Schema keyword in naive generators; `z.lazy` | ok in the trial |
| camelCase keys among snake_case (`exitCode`, `imageB64`, `filePath`, `httpStatus`, ...) | 9 | none | keep as written |
| `x-` extensions (`x-speakeasy-*`, `x-fern-ignore`) | vendor tooling | none changes the wire | ignored |

## 6. The 7 examples that contradict their schemas

The trial validated every `example` and `examples` on schemas, request bodies and 200 responses: 682 checked, 675 pass, 7 fail. In each case the example, not the generator, is wrong:

1. `ListEndpointsResponse`, the schema's own example: lacks `native_tools` and uses `service_tier` values the enum lacks.
2. the `GET /models/{author}/{slug}/endpoints` 200 example: lacks `architecture` (and has the same issues).
3. the `GET /embeddings/models` 200 example: lacks the required `links` and `total_count`.
4. the `GET /rerank/models` 200 example: the same.
5. the `GET /models` 200 example: the same.
6. the `GET /models/user` 200 example: the same.
7. the `GET /generation` 200 example: lacks `data.workspace_id`.

They will recur on each update; the test that validates examples keeps an allow-list that may only shrink.

## 7. Alpha endpoints that will drift

`/api/alpha/decisions` and `/api/alpha/extractions` say "the shape may change"; `/systemone` is the stable alias of the decisions pair. They are the likeliest source of drift, so the drift check reports them first. The `Decisions` request `state` description speaks of `image_url`, `input_audio` and `video_url` parts, but the schema is a string, a free map, or an array of unknown.

## 8. Usage, cost and finish-reason notes for the converters

Three token vocabularies, none shared:

| Where | Schema | Token fields |
|---|---|---|
| Chat, Embeddings | `ChatUsage` and the inline embeddings usage | `prompt_tokens`, `completion_tokens`, `total_tokens`; `prompt_tokens_details` {`cached_tokens`, `cache_write_tokens`, audio, video}; `completion_tokens_details` {`reasoning_tokens`, accepted and rejected prediction, audio} |
| Responses, Messages, Decisions, Extractions | `Usage` (OpenAI Responses usage plus extras), `AnthropicUsage` plus extras | `input_tokens`, `output_tokens`; Responses adds `input_tokens_details` {`cached_tokens`, `cache_write_tokens`} and `output_tokens_details` {`reasoning_tokens`}; Messages adds `cache_creation_input_tokens`, `cache_read_input_tokens`, `server_tool_use`, `iterations` |
| Generation | `GenerationResponse` | `tokens_prompt`, `tokens_completion`, `native_tokens_*` |

- Arithmetic (a converter note, not from the spec): OpenRouter `prompt_tokens` include cache read and write; Anthropic and Bedrock `input_tokens` exclude them.
- `cost` is `number|null` in `ChatUsage` and a plain optional number in Decisions, Extractions and rerank. `CostDetails` is attached only to Chat, Embeddings and Decisions. `is_byok` marks a bring-your-own-key call.
- `ChatFinishReasonEnum` is an open enum: `tool_calls`, `stop`, `length`, `content_filter`, `error`, or null (null on every chunk but the last when streaming). Messages uses `ORAnthropicStopReason` for `stop_reason` and a `stop_details` object; in `message_start` both `stop_reason` and `stop_sequence` are typed `any`.
- Tool-server names vary for one idea (`WebSearchServerTool`, `OpenRouterWebSearchServerTool`, `WebSearchServerTool_OpenRouter`, `ChatWebSearchShorthand`); `ChatServerToolChoice.type` is an open string; `ChatToolChoice` is an `anyOf` of string literals.

## 9. Tool choice for the generator

`@hey-api/openapi-ts` 0.99 with the `@hey-api/typescript` and `zod` plugins (`compatibilityVersion: 4`) converted all 729 schemas without a warning: 780 exports (729 schemas plus per-operation Body, Response, Headers and Query wrappers), 318,533 bytes with doc comments, 0.94 s. It compiled clean under TypeScript 5.9.3 and 7.0.2 (check 0.56 s); importing the exports takes 79 ms and 2000 `ChatRequest` parses take 21 ms. Types are derived with `z.input` and `z.infer`; the 425 KB `types.gen.ts` is not needed. Not tried: `orval` and `openapi-zod-client` (both generate HTTP clients that would be deleted; the second targets Zod 3 and OpenAPI 3.0), generation under Zod 3, real network responses. Fallback with no generator: Zod 4's experimental `z.fromJSONSchema` built 659 schemas and passed 658 examples (14 to 47 ms to build a large root; cache it), with types from a second tool. A custom generator (about 300 lines) is only worth it if the post-processing outgrows the generator. `hey-api` is pre-1.0: pin the version and review the generated diff at each bump.
