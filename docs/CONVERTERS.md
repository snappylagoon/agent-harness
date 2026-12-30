# Provider converters

Every model provider is a pure converter to and from the OpenRouter chat shape (`ChatRequest`, `ChatResult`, `ChatStreamChunk` of `@agent-harness/openrouter`). The foundation lives in `packages/core/src/converters/`; each provider adds its own folder there (Ollama, OpenAI and OpenRouter, Anthropic, Gemini, Bedrock Converse). OpenRouter-shaped objects keep snake_case in TypeScript (AGENTS.md, naming rule).

## The contract (`Converter.ts`)

`ProviderConverter` has `capabilities(model)`, `toProviderRequest(req, ctx)`, `fromProviderResponse(res, ctx)`, `fromProviderStream(ctx)` (push provider events, get chunks; `end()` flushes) and `errorMap(error)`. A converter does no I/O and reads no clock: ids come from `IdSource`, media the provider cannot fetch from `ResolvedMedia` (a `MediaResolver` fills it in the transport), the result id and time from the context. A refusal is a value (`ConversionRefusal`, shown as a 400 `invalid_request` by `refusalToChatError`), never a throw. `ConversionReport` says what was `dropped`, `emulated` and `adjusted`; it is a harness extension, not part of the wire result. Finish reasons, error types and part types are spelled once in `Converter.ts`.

## The policy (`Policy.ts`)

`unsupportedOf(req, caps)` lists the set parameters a model does not list: the router uses it to filter candidates and a converter uses it per request. `applyPolicy` gives each set parameter a disposition: `pass`, `emulate` (a faithful rewrite, for example a forced tool for a JSON schema), `drop` (reported) or `refuse`. `provider.require_parameters` turns every drop into a refuse. Always refused, whatever it says: a part the model cannot read, a forced tool choice without callable tools, a strict `json_schema` that cannot be enforced, `grammar` and `python`, `logprobs` asked and unsupported, a reasoning effort the model does not honour.

## Usage (`Usage.ts`)

`normaliseUsage` makes `prompt_tokens` the whole input (cache reads and writes included) and `completion_tokens` the whole output (reasoning included), and recomputes the total. Core's `AiUsage.inputTokens` stays the uncached input (`usageFromChat`, `usageToChat`). `AiUsage` also carries `reasoningTokens` and `cost`; `AiTurn` carries `providerStopReason` and `logprobs`; `AiCallError` carries `status`, `errorType`, `retryAfterMs` and `providerStopReason` (all optional).

The normalization arithmetic delegates to the portable public
`@snappylagoon/ai/usage` export. Harness retains its required token totals,
OpenRouter wire schemas, provider-reported `cost`, usage units and optional-field
rules. A provider prompt smaller than its cache breakdown stays unchanged on the
wire; only the uncached input in `AiUsage` is clamped to zero. The shared module
loads no provider, filesystem or Cordis code. Transport cancellation, streaming,
error mapping and Harness pricing continue through their existing owners.

## Shared AI runtime (opt-in)

Harness selects the versioned `@snappylagoon/ai` 0.3.0 archive from
`vendor/snappylagoon-ai-0.3.0.tgz`. The adjacent JSON provenance records its
source commit and measured SHA-256. Core declares the local archive as a runtime
dependency; the root declares it for tooling. Neither resolves a sibling checkout.
Usage normalization above is the default across the existing converters.

`SharedAiBinding` and `createSharedOpenAiBinding` are available through
`@agent-harness/core/SharedAi` and the existing `BindingComposition` entrypoint.
They use the public shared provider, generation runtime and Harness stream bridge.
Composition explicitly injects fetch, credential headers, IDs and clock; importing
the module starts no request. The adapter implements `IAiBinding`, including
nonstream generation by assembling the same validated OpenRouter chunks.
The default protocol table still selects the existing bindings. No default
provider transport has switched to the shared runtime.

| Supported input | Shared contract |
| --- | --- |
| Resolved provider/model; system, developer, user and assistant text | ModelRef and Message |
| Mixed user text and image URLs without image detail | Text and media parts; original URLs preserved |
| Function tool definitions with JSON parameters, calls and string results | ToolSchema and tool content parts |
| Auto, none, required or named tool choice | toolChoice |
| Temperature, max_completion_tokens and scalar/array stops | Sampling, output limit and stop array |
| Text, JSON object or explicitly strict JSON schema format | Output format request |

Unknown fields are refused before provider invocation, including nested fields.
The shared provider ID must match `route.model.provider`, the converter protocol;
it is distinct from the Harness provider configuration ID. Composition supplies
the correct instance for each endpoint and credential configuration.

An open stream ends in one finish or error. `readTimeout` is seconds of server
silence (300 by default), using the same read guard as the existing HTTP binding.
It covers credential headers, connection headers and idle body reads. Raw SSE
bytes, including keepalives, reset the idle deadline. Abort forwards the caller's
signal and releases blocked work; cleanup aborts before requesting iterator return.
Timers, abort listeners and owned response readers are released on every exit.
A fetch that resolves after cancellation still has its response body canceled.

`attempts` defaults to the existing HTTP policy's three openings, using
`streamWithRetry`. Each opening makes one shared-runtime attempt. The injected
`clock` owns backoff (0.5 seconds, doubling to the existing 8-second cap).
A valid numeric or HTTP-date Retry-After is a minimum wait, recorded as
`retryAfterMs`; the backoff cap never shortens it. Caller cancellation interrupts
retry notification and delay, and prevents another request. SystemClock clears
its timer on abort; custom clocks may accept the optional signal to release their
own resources, while the retry owner releases callers even for older clocks.
No retry occurs after any emitted chunk or usage-observer callback.
Client routing also stops fallback after emitted deltas, an assembled partial
answer or a usage snapshot, including observer-only zero/count/cost snapshots.
A retryable failure before observable work can still select the next offering.

Each OpenAI call retains its own HTTP body and in-band error projection through
the existing OpenAI error mapper and error boundary. Provider codes, status,
context overflow, quota, throttling and overload classifications are preserved.
Transport timeout, unreachable and abort classification share the existing HTTP
policy. No error state is shared between concurrent calls and no automatic
fallback sends a second request. Caller cancellation uses the nonretryable
canceled kind/code, matching AiCall cancellation; legacy HTTP streaming
cancellation remains unchanged.

Terminal errors carry assembled partial text, reasoning and complete valid tool
calls in `partial`. Incomplete tool JSON is omitted without inventing tool input.
Observed `native_finish_reason` or `finish_reason` remains in the error's
`providerStopReason` and in terminal streaming piece metadata. The normalized
`message_stop` delta, assembled `AiTurn` and shared nonstream binding result also
retain this optional raw reason (for example `eos`). Normalized `stopReason`
classification is unchanged; an absent native reason is not invented. Raw SSE reads may
contain several events; later stop details are published with the public terminal
event and never attached to preceding text/tool deltas. An unknown finish remains
an error with its raw reason. Partial output is never a successful completion or
a tool-execution request. Nonstream conversion also retains a supplied raw reason
on missing-choice, error-finish and malformed-tool-input errors; it omits the field
when no reason was supplied.

Context-window handling preserves an established API distinction. `fromChatResult`
maps `length` plus `model_context_window_exceeded` to an `AiTurn` with
`stopReason: ContextWindow`, retaining its message and usage for caller policy.
The operations caller (`packages/core/src/operations/Call.ts`) explicitly translates that
turn into `context_window_exceeded`. `StreamAssembler` returns the nonretryable
request error directly instead. The explicit context-window cases in
`tests/converters/Chat.test.ts` and `tests/core/GenerationResult.test.ts` establish
these contracts; retaining native metadata does not change either classification.

Cumulative usage is merged as snapshots, not added. Shared stream pieces, generated
binding results, terminal `AiTurn` values and errors retain `usageSnapshot` with
optional normalized counts and currency-tagged `estimatedCost`. The envelope is
retained before OpenRouter schema conversion. Missing counts remain absent;
explicit zero survives snapshot replacement. Partial and cost-only summaries are
emitted before errors/cancellation as well as on success. The usage observer sees
each provider snapshot once; summaries do not invoke it again. A summary fences
retries even without an observer.

Complete OpenRouter `chunk.usage` / result totals remain a compatibility projection
of the same snapshot, never an additional charge. Existing domain `AiUsage` still
uses required counts and its legacy zero-filled view when totals are unknown;
consumers needing presence or non-USD currency must read `usageSnapshot` instead.
This opt-in envelope retention does not claim that storage/billing/UI consumers
have adopted partial estimates. Reported OpenAI USD cost, including zero, is
carried through public shared usage events.
Non-USD costs supplied by custom providers require an explicit usage observer.
Unrepresentable output images, audio, annotations and logprobs produce a refusal.
Harness retains pricing, attribution and tool execution.

Image detail, non-user images, other media, signed/history reasoning, cache directives, model fallback and provider
routing, penalties, top_p/top_k, seed, logprobs, service tiers, max_tokens dialects,
metadata, parallel-tool policy, strict/deferred/server tools, grammar/Python and
non-strict/schema-description output variants remain on existing bindings.
The adapter does not expose embeddings, rerank, media jobs or model discovery.
A JSON format request alone does not claim local validation of returned text.

Default transport adoption still needs the richer input paths above and
agreement on strict SSE content-type/terminator requirements. The shared provider requires
`text/event-stream`, a recognized finish reason and `[DONE]`; missing terminators
and unknown finish reasons fail explicitly. SharedAi emits a canceled error on
caller abort while legacy HTTP streaming suppresses it. Generic shared-stream
identity validation, SDK isolation and packaged browser imports remain acceptance
gates. The optional error metadata also needs packaged SDK declaration acceptance.
Existing default bindings retain their behavior.

`tests/converters/SharedAiBinding.test.ts` covers the base adapter.
`tests/converters/SharedAiParity.test.ts` exercises the public BindingComposition
factory with image/refusal, HTTP and in-band error, concurrent-call, timeout,
keepalive, cancellation, late response, socket and cost cases.
`tests/converters/SharedAiRetry.test.ts` covers attempts, backoff, Retry-After,
wait cancellation, observable-output fencing, partial messages and raw stop details.
`tests/converters/SharedAiUsage.test.ts` covers partial/zero/cost-only snapshots on
success, error and cancellation, observer delivery and single-count wire projection.
The historical AI 0.2.2 archive comes from source `239c42a7c1ad303dc795d51d6e0e0dc2564d52b5`;
its archive SHA-256 is `85f11f07f724b09f4a2b36caf3d4bbd8e73beaa6be5adc23f2c1a4d88144aa26`.
The original adjacent provenance remains byte-for-byte unchanged, including
`local candidate; independent verification pending`; package selection does not
promote that status to a public release. The previous archives remain available.
The independent Workspace Wave 12 run at `.cache/astra-w12-SwWfSn/run.log`
reported packaged AI and both Harness/Genspire compatibility replays passing for
these exact bytes. That result precedes this adoption and does not prove a fresh
Harness dependency install, default production-route parity or full Golden.
The earlier 0.2.2 adoption updated two manifest references and four Bun lock entries, with
SHA-512 integrity measured from the archive bytes. No install or lock regeneration
ran during that earlier preparation; installed dependency refresh was pending.
Existing provider defaults are unchanged.
The current 0.3.0 selection adds the shared catalogue pricing merge described in
[Models](MODELS.md#merge-rule). Its source is
`5c3fe2b4c5e89807eba8d625f4e5481ac81fe272` and archive SHA-256 is
`5613776c52e3acd11b53ef13ceaa9f9d861cf12ea06ea2b249dc8f03fcea650d`.
The cleared replacement archive/provenance is copied without rewriting it;
root/core manifests and four lock entries advance together. Earlier artifacts
and their historical evidence remain intact. Offline frozen-lock installation
with lifecycle scripts disabled succeeded for 0.3.0; root/core resolution selects
the installed candidate. Astra independently verified the scoped Harness pricing
regressions: 32/32 passed with 49 assertions, and scoped TypeScript 7.0.2 analysis
passed. Full-suite and production/live evidence remain pending.
The retry milestone is `409eea807dcb98bb3945c2572872e18b40d61a0a`.
Broader converter replay remains required; the scoped pricing result does not
certify it. No build ran during this adoption. During feature development the
focused verifier can run from the Harness Git root:

```sh
bun --no-env-file --no-install --conditions=repo test tests/converters/SharedAiBinding.test.ts tests/converters/SharedAiParity.test.ts tests/converters/SharedAiRetry.test.ts tests/converters/SharedAiUsage.test.ts tests/core/ClientChat.test.ts tests/core/StreamRetry.test.ts tests/converters/Usage.test.ts tests/converters/openai/OpenAi.test.ts tests/bindings/Protocols.test.ts --reporter=verbose --timeout=10000
bun run golden --only=G00-typecheck
bun run golden --only=G00-guards
bun run golden --only=G00-docs
```

## Core to chat (`Chat.ts`)

`toChatRequest(input)` (a `ChatInput`: system, stored `AiMessage`s, tools, cache points, resolved settings) and `toChatMessages(messages)` build a request (a `cache_point` part is `cache_control` on the text before it; the input's system and tools cache points close the system block and the tool list; `max_completion_tokens`, `reasoning.effort` (`off` is `none`) or `reasoning.max_tokens`, `tool_choice`). `fromChatResult(result, { providerStopReason, origin })` gives an `AiTurn` or an `AiCallError`; reasoning keeps its signature and redacted data through `reasoning_details`. A `stored_file` is refused: a resolver makes it bytes first. A tool result's `isError` is `is_error` on the `tool` message (an extension); a message's `id` and `caller`, `extension` and `embedding` parts have no slot in the chat shape.

## Streams (`ChunkAssembler.ts`)

`ChunkAssembler` adds chunks up to the `ChatResult` the same answer would be without streaming (text, reasoning details by `index`, tool call arguments by `index`, the last finish reason and usage); an in-band `error` chunk is kept in `error`.

## Ollama (`converters/ollama`)

`createOllamaConverter({ contextTokens, factsOf })` turns a `ChatRequest` into an `/api/chat` body and the NDJSON frames back into chunks; `converters/ollama/Embed.ts` does the same for `/api/embed`. The binding (`bindings/ollama`) is transport, retry and discovery; `bindings/ollama/Chat.ts` is the thin glue around the converter (the Ollama-specific steps) and `converters/Boundary.ts` (`ChunkDeltas`, `callErrorOfChat`) turns chunks into the deltas the stream assembler reads and a converter's error into the `AiCallError` the retry rules read, for the Ollama and Bedrock bindings alike. The loop builds the chat request for every binding (see "The binding boundary").

- **Messages.** `developer` becomes `system`; an image is a base64 string on the message (a data URI, or bytes the transport resolved; Ollama fetches no URL); a text file is inlined as `[name]` and its text; audio, video and PDF are refused. A `tool` message is the tool's text with `tool_name` (from the id of the call before it); images a tool returned follow as a user message. An assistant message sends back its own thinking (a `reasoning.text` detail with no `format`, or `ollama`), never another family's signed text.
- **Tools and choice.** Function tools only; a model that declares no `tools` capability refuses them. `/api/chat` has no `tool_choice`: `auto` is the default, `none` is sending no tools, a forced or named choice is refused.
- **Structured output.** `json_object` is `format: "json"`, `json_schema` is `format: <schema>`; `grammar` and `python` are refused.
- **Thinking.** `think` is what the model declares in `/api/show`: a boolean (any effort is `true`, `none` is `false`; an effort other than `high` is reported as `adjusted`) or, for the gpt-oss family, a level string (`low`, `medium`, `high`) that is sent as it is; such a model always thinks, so `none` sends nothing. An effort asked of a model that does not think is refused. The thinking text comes back as `reasoning` and a `reasoning.text` detail with `format: "ollama"` and no signature.
- **Sampling.** `top_k`, `min_p`, `seed`, `stop`, `top_p`, `temperature`, the penalties and `max_completion_tokens` (as `num_predict`) go in `options`, with `num_ctx` from the provider's `context_tokens`. `logit_bias`, `top_a`, `parallel_tool_calls`, `service_tier`, `user`, `metadata`, `session_id` and cache fields are dropped and reported (refused under `require_parameters`); `logprobs` is refused.
- **Usage.** Ollama counts what it evaluated: `prompt_eval_count` leaves out the part served from its cache (`prompt_eval_cached_count`), so `prompt_tokens` is the two added and `cached_tokens` the second; a full hit may leave the first out. Counts come in the final frame only; a final frame with none is an error, never a guess. `done_reason` is `stop` even for a tool call, so a tool call is known by `tool_calls`.
- **Errors.** `{"error": "..."}` with the status: 404 is `not_found` (`model_not_pulled`), 429 `rate_limit_exceeded`, 5xx `server` (503 `provider_unavailable`, 504 `timeout`), a refusal that reads like a size limit `context_length_exceeded`; an `error` frame in the stream is an error chunk.

## OpenAI-shaped servers and OpenRouter (`converters/openai`)

DeepSeek direct uses the existing OpenAI-compatible binding with `connection.dialect: deepseek` and `max_tokens_field: max_tokens`. The converter maps disabled thinking to `thinking: {type: disabled}`, and low/high/max to enabled thinking plus `reasoning_effort`. Stored assistant reasoning is replayed as `reasoning_content` for this dialect; legacy Bedrock behavior is unchanged. OpenRouter may repeat an empty terminal choice on a trailing usage frame: the converter keeps its usage and emits only one finish. See the [bounded live report](specs/reports/DEEPSEEK_OPENROUTER_DEFAULTS.md).

`createOpenAiConverter({ flavour })`: `openai` for OpenAI's Chat Completions and the servers that copy it, `openrouter` for OpenRouter itself, whose shape is the chat shape (the body is the request as given, so `provider`, `models`, `plugins` and `route` travel; only what the model does not list is left out and reported).

- **OpenAI flavour.** The request is nearly the identity: `max_tokens` is `max_completion_tokens` (or `max_tokens` for servers that still read it, `maxTokensField`), `developer` is `system` unless the model takes it, `reasoning` and `reasoning_details` are stripped, `cache_control` is dropped and reported (the prefix cache is automatic), `fast` is `priority`, `session_id` is the cache key when none was given, `defer_loading` is stripped, server tools and `video_url` are refused, and what only OpenRouter takes (`top_k`, `min_p`, `top_a`, `repetition_penalty`, `provider`, `models`, `plugins`, `route`, ...) is dropped and reported.
- **Reasoning is not here.** Chat Completions returns only `reasoning_tokens`, never reasoning text, so a model declares `reasoning` only when the server takes `reasoning_effort` (`OpenAiModelFacts.reasoningEfforts`); replayable or summarised reasoning needs the Responses API, a separate converter. A server's own `reasoning` or `reasoning_content` field is kept as `reasoning` with a detail.
- **Streams.** `stream: true` asks for `stream_options.include_usage`. Whatever a server does with the usage (on the last choice chunk, or after it), the translator emits it as the last chunk, with no choices; a stream with no finish reason ends in an error chunk.
- **Usage and finish.** OpenAI's `prompt_tokens` already holds the cache reads and `completion_tokens` the reasoning, so they pass through `normaliseUsage` unchanged; `function_call` and a `stop` that carries tool calls are `tool_calls`; an unknown finish reason is `stop`.
- **Errors.** `{error:{message,type,param,code}}`: `context_length_exceeded` is its own kind, `insufficient_quota` is 402 `payment_required`, `server_is_overloaded` is 529 `provider_overloaded`, 401, 403, 404, 413, 422 and 429 keep their status; an OpenRouter body already carries `metadata.error_type` and passes through.

Anthropic and Gemini share `Sse.ts` (the server-sent-events framing: a chunk may end anywhere, even inside a multi-byte character) and `WireHelpers.ts` (the refusal helper, `dropOrRefuse` for a hint the policy does not classify, data URIs, the schema keyword stripper, `StreamPhase`). They are pure: `anthropicConverter` and `geminiConverter` are the objects the HTTP bindings below call.

## Anthropic Messages (`converters/anthropic`)

- **Models.** `anthropicProfile(id)` reads a direct id (`claude-opus-4-6`, `claude-sonnet-4-5@20250929`, with or without the Bedrock prefix) with the generation table of `bindings/bedrock/Claude.ts`: what a Claude can do follows its generation (budget, hybrid, adaptive, always-thinking), not the platform.
- **Thinking.** A budget generation gets `thinking: {type: enabled, budget_tokens}` (clamped under `max_tokens`); a hybrid one takes a budget when `reasoning.max_tokens` is given and effort otherwise; an adaptive or always-thinking one gets `thinking: {type: adaptive, display}` and `output_config.effort`. `reasoning.exclude` is `display: omitted`. A model that always thinks cannot be told `none`. A model whose id is not a Claude id (a model behind an Anthropic-compatible gateway, for example a Gemini model) is asked in the budget form at low, medium and high (`BUDGETS`, clamped under `max_tokens`) when reasoning is asked, and gets no `thinking` field otherwise. Whether it may be asked at all is decided before the converter: from the capability probe stored with the discovered model (`bindings/anthropic/Probe.ts`; a model that answered a budget request with a thinking block is `supported`), not from its id. A probed model resolves with the provider's own parameters plus `reasoning`, and with the efforts `off`, `low`, `medium` and `high`. Such a model may return a thinking block with an empty signature: the text is kept as `reasoning`, and an unsigned block is not sent back (Replay, below). Sampling is dropped and reported on a generation that takes none; while thinking, a `temperature` other than 1, a `top_p` below 0.95 and any `top_k` are dropped and reported.
- **Replay.** `reasoning_details` of format `anthropic-claude-v1` become `thinking` (text and signature, the pieces of one `index` joined) and `redacted_thinking` blocks, first in the assistant turn. Anything unsigned or from another origin is dropped and reported.
- **Structured output.** `json_schema` is native `output_config.format`; objects are closed and the keywords Claude does not enforce (numeric and string bounds) are removed and reported as adjusted. `json_object` is emulated with a system sentence and reported as emulated.
- **Cache.** The top-level `cache_control` and the per-part markers (`cache_control`, `prompt_cache_breakpoint`) are native; over four breakpoints the earliest are dropped and reported.
- **Usage.** `input_tokens` leaves out cache reads and writes, so `prompt_tokens` adds them; `output_tokens` already holds the thinking tokens, named in `completion_tokens_details.reasoning_tokens`.
- **Stream.** `createAnthropicSseDecoder` and `createAnthropicStream`: `signature_delta` becomes a `reasoning_details` entry with the block's `index`, `input_json_delta` fragments pass through as tool call `arguments`, an `error` event after HTTP 200 is an in-band error chunk, and a stream that ends before `message_stop` is an error.
- **Errors.** `error.type` first, the HTTP status second; a 400 about the prompt size or `max_tokens` has its own `error_type`.

## Gemini (`converters/gemini`)

- **Models.** `geminiProfile(id)` is the per-model-id table in the header of `gemini/Models.ts`: 2.5 thinks by `thinkingBudget` (with the model's range), 3 and later by `thinkingLevel`; from 3.6 `temperature`, `topP` and `topK` are ignored and the penalties are an error, so they are dropped and reported; logprobs are refused from 3.
- **Parts.** Images, audio, video and files are `inlineData` (a data URI, or bytes the transport resolved into `ctx.media`) or `fileData` (a Cloud Storage, YouTube or Files API URL). Any other URL is refused with what to do: resolve it first. Tool results are `functionResponse` parts of a user turn, the name recovered from the call that made the id.
- **Reasoning.** Thought parts become `reasoning.summary`; a `thoughtSignature` on any part becomes a `reasoning.encrypted` entry (`id` is the function call id, `text` or `thought`) and is re-attached to the same part on replay. A function call of a Gemini 3 history that has no signature gets Google's documented `skip_thought_signature_validator` and an `adjusted` entry.
- **Usage.** `thoughtsTokenCount` is added to the completion; `promptTokenCount` already includes the cached tokens.
- **Stream.** Each SSE event is a whole answer whose parts are deltas; a function call arrives whole and is one chunk; usage is the last event's.
- **Parallel calls.** There is no field to forbid them. `parallel_tool_calls: false` is reported as emulated and the transport sets `singleToolCall` on the response context so only the first call is kept.
- **Caching.** Explicit caching is a resource made beforehand: the converter takes a `cachedContent` name from the request context and otherwise reports `cache_control` as dropped.
- **Errors.** Both the gRPC status (`INVALID_ARGUMENT`) and the snake_case code of the AI Studio page are read; a blocked prompt is a 400 `content_policy_violation`.

## Amazon Bedrock Converse (`converters/bedrock`)

`createBedrockConverter({ reasoningDisplay })`: `Request.ts` (a `ChatRequest` to the input of `Converse` / `ConverseStream`), `Response.ts`, `Stream.ts` (the SDK's decoded events to chunks), `Errors.ts` (an exception name to the OpenRouter error) and `Capabilities.ts`. The Bedrock binding is the SDK client, signing and retry around it: it takes a `ChatRequest` and a route, builds the body with `toProviderRequest`, streams the frames through `fromProviderStream`, and classifies its errors through `bedrockError` and `callErrorOfChat`. `converseRequest(context)` in `bindings/bedrock/Converse.ts` is `toChatRequest` then `toBedrockRequest`, kept as the context-to-bytes entry the golden tests and the request tests read; no binding calls it.

- **Bytes are a guarantee.** A session in flight has a cached prefix, and a body that changes by one byte starts it over. `tests/converters/bedrock/Golden.test.ts` holds the converter to bodies captured from the Converse request map that existed before it (`fixtures/<case>.json`, cases in `Cases.ts`: cache points on system, tools and history at 5 minutes and 1 hour, a tool loop with signed and redacted reasoning and a failed result, a thinking budget, forced and any tool choice, files by bytes and `s3://`, another model family); the same cases run through the binding's request map, and the older `tests/core/BindingsConverse*.test.ts` and `ReasoningReplay.test.ts` still pass over the converter.
- **Refusals keep their codes.** A `ConversionRefusal` may carry the harness `code` (`AiErrorCode`): the binding reports the same `request` error as before (`temperature` 0, `seed`, `response_format`, a forced tool while thinking, an http file, an unlisted format). A hint with no Converse field (`top_k`, the penalties, `logit_bias`, ...) is dropped and reported, or refused under `require_parameters`.
- **Reasoning.** The model family's adapter (`reasoning/`) asks for the thinking fields and decides which earlier reasoning is replayed, from the request's `reasoning` (`effort` and `max_tokens`; `none` is `off`) and `reasoning_details` (`format` names the writer). `toChatRequest` now keeps the effort beside a budget, so a budget generation and a hybrid one read what they read before.
- **A failed tool result** travels as `is_error: true` on the `tool` message (a harness extension: the chat shape has no slot), and is `status: "error"` on Converse.
- **Cache.** `cache_control` on a text part is a `cachePoint` block after it, on the last tool after the tool list, on the system text after the system block; `ttl` is sent only when the point carries one. A cache point that followed a file with no text before it in the message moves back to that text: the engine places its points after text and tool results.
- **Answer and stream.** `stopReason`: `end_turn` and `stop_sequence` are `stop`, `tool_use` `tool_calls`, `max_tokens` and a full window `length`, a guardrail `content_filter`; `malformed_*` is a retryable error, never a finish. `inputTokens` leaves out the cache, so `prompt_tokens` adds the reads and writes back. A stream that ends before its usage is an error chunk. `ChatUsage` has no slot for the 1-hour cache writes that pricing needs, so the binding reads them off the raw usage (`bedrockCacheWrite1hTokens`) and sets `cacheWrite1hTokens` on the usage frame. A window stop reaches the assembler through the binding, which passes the raw `stopReason` to `ChunkDeltas`.
- **Errors.** `ThrottlingException` 429 `rate_limit_exceeded`, `ValidationException` 400 (a too-long input is `context_length_exceeded`), `AccessDeniedException` 403, `ResourceNotFoundException` 404, `ModelTimeoutException` 524, `ServiceUnavailableException` and `ModelNotReadyException` 503, `InternalServerException`, `ModelErrorException` and `ModelStreamErrorException` 500; an unknown name is `unmapped`. A stream member name (`throttlingException`) is read the same.

## Registry (`Registry.ts`)

A provider's `protocol` names its converter (`ConverterProtocol`: `bedrock_converse`, `ollama`, `anthropic_messages`, `gemini_generate_content`, `openai`, `openrouter`); `converterFor(provider)` builds it from the provider's `connection` and throws for an unknown protocol, naming the known ones. `routeOf(resolved)` is the converter and the `ModelRef` of a resolved link (the offering of `<provider>:<model>` in the models catalogue, see [MODELS.md](MODELS.md)): the model is the provider's own id (`wireId`), never the harness-level address. `converters/index.ts` is the barrel.

## The binding boundary

`IAiBinding` (`packages/core/src/Execution.ts`) is transport plus the provider's converter and nothing else. It takes a `ChatRequest` and a `ChatRoute` (the converter's `ModelRef` with the provider's own wire id, the provider, the resolved link, `requireParameters`, and `onReport`, which receives what the converter dropped, emulated or adjusted), and answers in the chat shape: `generate(request, route, signal)` gives a `ChatResult` or an `AiCallError` (left out by a binding that always streams on the wire, as Bedrock does; the client then folds the stream), `stream(request, route, signal)` yields `ChatStreamItem`s: the converter's chunk with what only the raw frame knows (`providerStop`, `cacheWrite1hTokens`), or the error that ends the stream. A binding retries before it has delivered anything, so a chunk that says nothing (a role-only opening) is not yielded (`chatPieces`). Embeddings are not a chat call: `embed(request: EmbedRequest)` stays on the binding and answers an `AiTurn` with one `embedding` part per input. Decisions, rerank and extractions are not chat calls either: the optional `decide`, `rerank` and `extract` take the OpenRouter request (`DecisionsRequest`, `RerankRequest`, `ExtractionsRequest`) with the provider's wire model and answer the generated result or an `AiCallError`; a binding without one serves no such kind. `shape: "chat"` brands a binding; the scripted and recording fakes and the `stress` mock of `plugin-providers` are chat bindings too, and the old `AiContext`, `AiGeneration` and `IAiContextBinding` are deleted.

`AiClient.generate` and `stream` take a `ChatRequest` (the agent loop builds it from the stored transcript with `toChatRequest`, a `ChatInput`); `text` builds one for you. `packages/core/src/ChatCall.ts` maps the answer: `fromChatResult` (or `ChunkDeltas` and `StreamAssembler`) out to an `AiTurn`, then the text-tool-call repair. The stored transcript stays `AiMessage`. No binding builds an `AiTurn` for chat. The client resolves a model name through the links catalogue: an address (`<provider>:<model>`) is one link, anything else a card whose offerings `resolveRoutes` lists, narrowed by the call's `models` and `provider` options (`only`, `order`, `ignore`, `allow_fallbacks`, `require_parameters`, kept on the settings as `route`). An offering the capabilities refuse is skipped. The next offering is tried only when one failed with a retryable error after its own retries, and before anything was delivered. What the converter dropped is on the generation as `dropped`. An `AiCallError` carries the HTTP `status` and the chat shape's `errorType` it came with.

The one policy: every converter decides the unsupported parameters with `unsupportedOf` (Bedrock's hints included); the refusals that exist before the call (`unsupportedSettings`) are the loop's and unchanged.

## The HTTP bindings (`bindings/openai`, `openrouter`, `anthropic`, `google`)

One transport, four protocols. `bindings/http/HttpBinding.ts` is `HttpChatBinding`: it builds the body with the protocol's converter, sends it with an injectable `fetch`, reads one JSON answer or a server-sent event stream through the protocol's decoder (`converters/Sse.ts`), maps an HTTP failure through the converter's `errorMap` and `callErrorOfChat` (the status and the chat shape's `error_type` ride on the `AiCallError`), and retries what the error says can be retried (`Retry.ts`: a 429 or a 5xx before the first event; a failure after an event is delivered is the stream's last event). Aborting the signal, or closing the stream, aborts the request. A read that is silent for `read_timeout` seconds is a `timeout`. What differs per protocol is a spec of its URL, auth header and decoder:

| Protocol (`protocol`) | Binding | Request | Key | Model list |
|---|---|---|---|---|
| `openai` | `OpenAiBinding` | `POST {base_url}/chat/completions` (default `https://api.openai.com/v1`; any server that copies it) | `authorization: Bearer` (optional: a local server needs none) | `GET /models`: the ids |
| `openrouter` | `OpenRouterBinding` | `POST {base_url}/chat/completions` (default `https://openrouter.ai/api/v1`); the `provider` routing object and `models` pass through; `referer` and `title` of the connection are `HTTP-Referer` and `X-Title` | `authorization: Bearer` (required) | `GET /models`: ids, names, windows |
| `anthropic_messages` | `AnthropicBinding` | `POST {base_url}/v1/messages` (default `https://api.anthropic.com`); `anthropic-version` from the converter, `cache_control` and signed thinking blocks as the converter writes them | `x-api-key` (required) | `GET /v1/models`, paged |
| `gemini_generate_content` | `GoogleBinding` | `POST {base_url}/models/{id}:generateContent` or `:streamGenerateContent?alt=sse` (default `https://generativelanguage.googleapis.com/v1beta`) | `x-goog-api-key` (required, never in the URL) | `GET /models`, paged, those that `generateContent` |

The `connection` of each row is snake_case and strict (`plugin-providers/src/Connection.ts`): `base_url`, `read_timeout` (seconds, default 300), `attempts` (default 3), `headers`, and `max_tokens_field` plus optional `dialect: deepseek` (`openai`) or `referer` and `title` (`openrouter`). The key is never in the row: `credential_ref` names it (`secret:env:NAME`, `secret:db:name`), and the binding resolves it at each call through the host's secrets store (`plugin-providers` passes the `secrets` seam; a process with none resolves `secret:env:` only) and keeps nothing. A required key that is missing, or a reference that names nothing, is a request error (`auth_not_configured`, `secret_not_found`) before any request is made. `plugin-providers/{Openai,Openrouter,Anthropic,Google}` register a `providers` entry for each enabled row of their protocol, like Bedrock and Ollama; the shipped deployment enables DeepSeek direct and OpenRouter, and a deployment may add other providers in the user models file. Tests: `tests/bindings` (every protocol: the converter's bytes on the wire, stream decoding with split reads, error mapping, retry, abort, the key, discovery; a fake `fetch`, no network).

## Tests

`tests/converters/Support.ts` is the shared harness: the fixture loader over `tests/converters/<provider>/fixtures/<case>/`, validation against the generated schemas, the policy matrix driver (`dispositionFor`, `agreementProblems`) and the round-trip invariants (`expectUsageArithmetic`, `expectStreamEqualsResult`, `expectToolCallIdsPair`). The foundation tests are `Policy`, `Usage`, `Chat` and `ChunkAssembler` in the same folder. `tests/converters/ollama` and `tests/converters/openai` hold the golden cases of those providers (every folder under `fixtures/` is a case: request, provider body and report, answer, stream, failures) run by `tests/converters/ollama/CaseRunner.ts`, the policy matrices, the usage and finish-reason tables, the stream translators, and (Ollama) the binding over a stand-in `fetch`.

The request-byte golden tests are `tests/golden`: `RequestBytes.test.ts` runs the real agent loop against a fake Bedrock runtime and holds the ConverseStream bytes of the main chat call (system, tools, messages, cache points, reasoning replay) to files captured before the chat boundary existed (`fixtures/request-bytes-loop`, never regenerated); `ChatRequestLoop.test.ts` runs the loop with the scripted binding and holds the `ChatRequest` it hands the client (system as the first message, the tools, the transcript, where `cache_control` sits). `AllFixtures.test.ts` checks the OpenRouter side of every converter's fixtures, and the Bedrock chat requests, against the generated schemas in one table.

`tests/converters/AllFixtures.test.ts` iterates every converter's fixture cases in one file: the OpenRouter side of each (request, result or error body, every stream chunk) must parse with the generated schemas of `packages/openrouter`, the provider request may use only the top-level fields of the provider's table (`PROVIDER_FIELDS`; a new field is added there with the doc), and a report is the three lists or a refusal. `tests/golden/RequestBytes.test.ts` is the loop-level byte test: a real `AiAgent` over an `AiClient` and a Bedrock binding with a fake runtime, for plain text, a tool loop with a signed thought replayed, cache points of 5 minutes and 1 hour, and a forced tool; each ConverseStream body of the scenario is compared with `tests/golden/fixtures/request-bytes-loop/<case>.json`, which was captured by the same test run (`UPDATE_GOLDEN=1`, only for a missing file) at the integration branch before the chat boundary existed (`74d86a6a`). `tests/converters/bedrock` holds the byte-for-byte golden cases and the converter tests (refusals as a table, finish and error tables, a stream that adds up to the whole answer, capabilities against what is passed); `Registry.test.ts` the protocol table. Pending live gates (never run in this work: they need a paid model, the person's AWS profile or their running desktop app): Bedrock with the AWS profile (a real stream, 1-hour cache write counts, throttling and window stops); OpenRouter (a key; `provider.only/order/allow_fallbacks` and `models` fallback live); the Anthropic and Gemini first-party APIs with a key; an Ollama server with the models of the fixtures; the running desktop app on a session that was started before the change (the prompt-cache read of its next turn). Not checked against the real services: the Anthropic structured-output schema subset on the first-party API, `top_k` and forced tool choice with thinking, `service_tier` and `speed` for `priority`/`fast`, the default `max_tokens`; the Gemini `responseJsonSchema` against `responseSchema` per model, `parametersJsonSchema` on every model, the dummy signature, the budget bounds per 2.5 model, the thinking levels per 3.x and 4 model, streaming usage being cumulative, the error body shape on `generateContent`.

## Routing through the links catalogue (`models/Route.ts`)

`resolveRoutes(catalogue, { model, models, provider })` answers the ordered, resolved offerings that may answer a request: `model` is a card id (`vendor/slug`, through `linksOf`) or a `<provider>:<model>` address (one link), `provider.only` / `ignore` / `order` pick and rank providers by id, `models` adds fallback cards after every offering of the first, and `provider.allow_fallbacks: false` keeps the first candidate only. An empty answer is the `no_route` request error. It is pure over the catalogue port; `routeOf(resolved)` then gives a candidate's converter and model. `AiClient` tries the candidates in order (see "The binding boundary"): a retryable failure, after the binding's own retries and before anything was delivered, moves to the next one.

## Not checked live

DeepSeek Flash, DeepSeek Pro and OpenRouter Luna completions, streams and tool continuations were verified on 2026-12-13 (report above). Other live coverage remains pending: Bedrock with an AWS profile, paid models, OpenRouter, Anthropic, Gemini and Ollama calls, the running desktop app, and the items of the converter study marked unverified (section 9 of the working file `CONVERTERS.md`, kept outside the repository). The golden fixtures say what the converters make, not what a provider accepts.
