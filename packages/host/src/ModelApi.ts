/**
 * The model API seam (docs/AUTH.md, "Model API seam"): what the `/api/v1` and `/api/alpha` routes call, so a route holds no
 * storage and no provider knowledge. `host.modelApi` is one narrow object over the host's `AiClient`; there is no second provider path.
 *
 * Every call, in this order: the scope (`models:call` or `*`, else `forbidden_scope`), the token's rate limit, its allowed models, its
 * output-token cap and its daily spend; then the call through the client; then one record (`ModelApiRecord`: a generation id, the model,
 * provider, tokens, cost, latency, finish reason, status and the token id as attribution, purpose `api`). `generation(id)` and
 * `generationContent(id)` read that record back in the spec's shapes. A refusal is a `ModelApiError` with its HTTP status and
 * the spec's `error_type`.
 *
 * The image, video, speech and transcription calls (`image`, `imageJobCreate`, `videoCreate`, `speech`, `transcribe` and the job reads)
 * pass the OpenRouter wire objects through. Each answers `Generated<T>`: the provider's result plus `generationId`, the id of the record
 * the call left, so the route sets `X-Generation-Id` from it. A job is remembered in `IModelApiJobs` (tenant + kind + job id -> the provider
 * address and the creating call's generation id): a poll or a content read goes to the same provider and answers the creating call's
 * generation id; an unknown id, or another tenant's, is a 404. The job's final cost is added to the creating record when a poll first
 * sees it completed.
 *
 * The record store is a port (`IModelApiRecords`); the default keeps the newest records in memory, which is what a token's daily spend is read
 * from too. A durable ledger behind the port is the one piece left (see docs/AUTH.md).
 */

import {
  AiContentKind,
  AiErrorCode,
  AiStopReason,
  isAiCallError,
  newId,
  type AiCaller,
  type AiCallError,
  type AiTurn,
  ChatErrorType,
  type ChatRequest,
  type ChatResult,
  type ChatStreamChunk,
  type AiCall,
  type MediaAnswer,
  type MediaBytes,
  type TranscribeRequest,
  isTranscribeUpload,
  type AiStreamEvent,
  API_PURPOSE,
  AI_SCOPE_ALL,
  AI_SCOPES,
} from "@agent-harness/core";
import type { ImageGenerationJobResponse, ImageGenerationRequest, ImageGenerationResponse, SpeechRequest, STTResponse, VideoGenerationRequest, VideoGenerationResponse, DecisionsRequest, DecisionsResult, ExtractionsRequest, ExtractionsResult, MessagesRequest, MessagesResult, RerankRequest, RerankResult, ResponsesRequest, ResponsesResult } from "@agent-harness/openrouter";
import { Scope, ignoreUnknown } from "@agent-harness/protocol";
import type { ITokenLimits } from "@agent-harness/sessions/auth/Authenticator";
import type { ModelOffering } from "./methods/Models";
import { RateLimiter, modelAllowed } from "./ModelApiLimits";
import { UnsupportedFields, kindModelOf, chatResultOf, chunkOf, endpointsOf, finishReasonOf, messagesResultOf, messagesToChat, modelIdOf, modelOf, responsesResultOf, responsesToChat } from "./ModelApiShapes";
import type { Dropped } from "./ModelApiShapes";

/** The prefix of a generation id (`gen-...`), the spec's `^gen-[0-9A-Za-z-]+$`. The one home of the literal. */
export const GENERATION_ID_PREFIX = "gen-";

/** The kinds of call a record names (the route it came through). */
export const ModelApiKind = {
  Chat: "chat",
  Responses: "responses",
  Messages: "messages",
  Embeddings: "embeddings",
  Rerank: "rerank",
  Decisions: "decisions",
  Extractions: "extractions",
  Image: "image",
  ImageJob: "image_job",
  Video: "video",
  Speech: "speech",
  Transcription: "transcription",
} as const;
export type ModelApiKind = (typeof ModelApiKind)[keyof typeof ModelApiKind];

/** A refusal or failure of a model API call: the code, the HTTP status the route answers, and the spec's `error_type`. */
export class ModelApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly errorType: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ModelApiError";
  }
}

/** Who is calling, and with what: what the route knows after it authenticated the bearer token. */
export type ModelApiContext = {
  readonly caller: AiCaller;
  readonly tenant: string;
  readonly tokenId: string | null;
  readonly signal?: AbortSignal;
  /** The token's scopes (`host.authenticate`): `models:call` or `*` is required. */
  readonly scopes: readonly string[];
  /** The token's limits; absent or null: unlimited (a static or launch token). */
  readonly limits?: ITokenLimits | null;
};

/** What a call did not have or did not produce: absent as null. */
type ModelApiOptional = {
  readonly tokenId: string | null;
  readonly provider: string | null;
  readonly costUsd: number | null;
  readonly finishReason: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
};

/** One call, as kept. */
export type ModelApiRecord = ModelApiOptional & {
  readonly id: string;
  readonly tenant: string;
  readonly callerId: string;
  /** The ledger purpose: `API_PURPOSE`. */
  readonly purpose: string;
  readonly kind: ModelApiKind;
  readonly model: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly cachedTokens: number;
  readonly reasoningTokens: number;
  readonly latencyMs: number;
  readonly status: "ok" | "failed";
  readonly streamed: boolean;
  readonly createdAt: Date;
  /** The request and the answer as sent and received, when the seam keeps bodies. */
  readonly request: unknown;
  readonly response: unknown;
};

export interface IModelApiRecords {
  put(record: ModelApiRecord): Promise<void>;
  /** A record of this tenant by id, else null. */
  get(tenant: string, id: string): Promise<ModelApiRecord | null>;
  /** USD this token spent since `since` (records with no price count 0). */
  spentSince(tokenId: string, since: Date): Promise<number>;
}

/** The newest `capacity` records in memory. */
export class InMemoryModelApiRecords implements IModelApiRecords {
  private readonly rows = new Map<string, ModelApiRecord>();

  constructor(private readonly capacity = 5000) {}

  async put(record: ModelApiRecord): Promise<void> {
    this.rows.set(record.id, record);
    if (this.rows.size > this.capacity) {
      this.rows.delete(this.rows.keys().next().value as string);
    }
  }

  async get(tenant: string, id: string): Promise<ModelApiRecord | null> {
    const row = this.rows.get(id);
    return row !== undefined && row.tenant === tenant ? row : null;
  }

  async spentSince(tokenId: string, since: Date): Promise<number> {
    let total = 0;
    for (const row of this.rows.values()) {
      if (row.tokenId === tokenId && row.createdAt.getTime() >= since.getTime()) {
        total += row.costUsd ?? 0;
      }
    }
    return total;
  }
}

/** A job the seam created: where to ask for it again. */
export type ModelApiJob = {
  readonly tenant: string;
  readonly kind: typeof ModelApiKind.ImageJob | typeof ModelApiKind.Video;
  readonly jobId: string;
  /** `<provider>:<model>`: the provider that owns the job. */
  readonly address: string;
  /** The model as the caller named it. */
  readonly model: string;
  /** The id of the creating call's record. */
  readonly generationId: string;
  readonly tokenId: string | null;
  /** The cost was added to the creating record. */
  readonly settled: boolean;
};

export interface IModelApiJobs {
  put(job: ModelApiJob): Promise<void>;
  /** A job of this tenant, else null. */
  get(tenant: string, kind: ModelApiJob["kind"], jobId: string): Promise<ModelApiJob | null>;
}

/** The newest `capacity` jobs in memory. */
export class InMemoryModelApiJobs implements IModelApiJobs {
  private readonly rows = new Map<string, ModelApiJob>();

  constructor(private readonly capacity = 5000) {}

  private key(tenant: string, kind: string, jobId: string): string {
    return JSON.stringify([tenant, kind, jobId]);
  }

  async put(job: ModelApiJob): Promise<void> {
    const key = this.key(job.tenant, job.kind, job.jobId);
    this.rows.delete(key);
    this.rows.set(key, job);
    if (this.rows.size > this.capacity) {
      this.rows.delete(this.rows.keys().next().value as string);
    }
  }

  async get(tenant: string, kind: ModelApiJob["kind"], jobId: string): Promise<ModelApiJob | null> {
    return this.rows.get(this.key(tenant, kind, jobId)) ?? null;
  }
}

/** A media call's answer with the id of the record it left (the route's `X-Generation-Id`). */
export type Generated<T> = { readonly result: T; readonly generationId: string };

/** What the seam needs of the host's `AiClient` (it satisfies it). */
export interface IModelApiClient {
  generate(request: ChatRequest, options?: { readonly caller?: AiCaller | null; readonly stream?: boolean }): AiCall;
  embed(address: string, inputs: string | readonly string[], settings?: { readonly dimensions?: number }): AiCall;
  decide(request: DecisionsRequest, signal?: AbortSignal): Promise<DecisionsResult | AiCallError>;
  rerank(request: RerankRequest, signal?: AbortSignal): Promise<RerankResult | AiCallError>;
  extract(request: ExtractionsRequest, signal?: AbortSignal): Promise<ExtractionsResult | AiCallError>;
  imageWire(request: ImageGenerationRequest, signal?: AbortSignal): Promise<MediaAnswer<ImageGenerationResponse> | AiCallError>;
  imageJobCreate(request: ImageGenerationRequest, signal?: AbortSignal): Promise<MediaAnswer<ImageGenerationJobResponse> | AiCallError>;
  imageJobGet(address: string, jobId: string, signal?: AbortSignal): Promise<MediaAnswer<ImageGenerationJobResponse> | AiCallError>;
  videoCreate(request: VideoGenerationRequest, signal?: AbortSignal): Promise<MediaAnswer<VideoGenerationResponse> | AiCallError>;
  videoGet(address: string, jobId: string, signal?: AbortSignal): Promise<MediaAnswer<VideoGenerationResponse> | AiCallError>;
  videoContent(address: string, jobId: string, signal?: AbortSignal): Promise<MediaAnswer<MediaBytes> | AiCallError>;
  speechWire(request: SpeechRequest, signal?: AbortSignal): Promise<MediaAnswer<MediaBytes> | AiCallError>;
  transcribeWire(request: TranscribeRequest, signal?: AbortSignal): Promise<MediaAnswer<STTResponse> | AiCallError>;
}

export type ModelApiOptions = {
  readonly client: IModelApiClient;
  /** The catalogue's enabled offerings (the host's `models()`). */
  readonly offerings: () => Promise<readonly ModelOffering[]>;
  readonly records?: IModelApiRecords;
  readonly jobs?: IModelApiJobs;
  readonly now?: () => Date;
  /** Keep the request and answer bodies for `generationContent`. Default true. */
  readonly keepBodies?: boolean;
  readonly limiter?: RateLimiter;
};

export type EmbeddingsRequest = { readonly model: string; readonly input: unknown; readonly dimensions?: number; readonly encoding_format?: string; readonly [key: string]: unknown };
/** The kinds that have a `GET <kind>/models` list. */
export type ModelsKind = typeof ModelApiKind.Embeddings | typeof ModelApiKind.Rerank | typeof ModelApiKind.Image | typeof ModelApiKind.Video | typeof ModelApiKind.Speech | typeof ModelApiKind.Transcription;
export type ModelsQuery = { readonly offset?: number; readonly limit?: number; readonly output_modalities?: string };

/** A converted call's answer with what the conversion left out. */
export type Reported<T> = { readonly result: T; readonly dropped: readonly Dropped[] };

type Usage = { prompt: number; completion: number; cached: number; reasoning: number; cost: number | null };
const NO_USAGE: Usage = { prompt: 0, completion: 0, cached: 0, reasoning: 0, cost: null };

function statusOfCall(error: AiCallError): number {
  if (error.status !== undefined) {
    return error.status;
  }
  switch (error.kind) {
    case "throttle":
      return 429;
    case "request":
      return 400;
    case "content_filter":
      return 422;
    case "canceled":
      return 499;
    default:
      return 502;
  }
}

/** A client error as the refusal the route answers. */
export function modelApiErrorOf(error: AiCallError): ModelApiError {
  const status = statusOfCall(error);
  const type = error.errorType ?? (status === 429 ? ChatErrorType.RateLimitExceeded : status >= 500 ? ChatErrorType.ProviderUnavailable : ChatErrorType.InvalidRequest);
  return new ModelApiError(error.code, error.message, status, type);
}

function usageOfTurn(turn: AiTurn): Usage {
  const usage = turn.usage;
  return {
    prompt: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
    completion: usage.outputTokens,
    cached: usage.cacheReadTokens,
    reasoning: usage.reasoningTokens ?? 0,
    cost: usage.cost ?? null,
  };
}

/** The spec's `api_type` of a record kind. */
function apiTypeOf(kind: ModelApiKind): string {
  switch (kind) {
    case ModelApiKind.Embeddings:
    case ModelApiKind.Rerank:
    case ModelApiKind.Decisions:
    case ModelApiKind.Extractions:
    case ModelApiKind.Video:
      return kind;
    case ModelApiKind.Image:
    case ModelApiKind.ImageJob:
      return "image";
    case ModelApiKind.Speech:
      return "tts";
    case ModelApiKind.Transcription:
      return "stt";
    default:
      return "completions";
  }
}

function providerOf(model: string): string | null {
  const colon = model.indexOf(":");
  return colon > 0 ? model.slice(0, colon) : null;
}

function startOfUtcDay(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

export class ModelApi {
  private readonly records: IModelApiRecords;
  private readonly jobs: IModelApiJobs;
  private readonly limiter: RateLimiter;
  private readonly now: () => Date;
  private readonly keepBodies: boolean;

  constructor(private readonly options: ModelApiOptions) {
    this.records = options.records ?? new InMemoryModelApiRecords();
    this.jobs = options.jobs ?? new InMemoryModelApiJobs();
    this.limiter = options.limiter ?? new RateLimiter();
    this.now = options.now ?? (() => new Date());
    this.keepBodies = options.keepBodies ?? true;
  }

  // -- the checks ----------------------------------------------------------------------------------------------------------

  private scope(ctx: ModelApiContext): void {
    // the door of the seam: models:call, ai:* or any ai:<category>; which kind a category reaches is the router's check
    const open = [Scope.Any, Scope.ModelsCall, AI_SCOPE_ALL, ...AI_SCOPES];
    if (!open.some((scope) => ctx.scopes.includes(scope))) {
      throw new ModelApiError(AiErrorCode.ForbiddenScope, `the token needs the ${Scope.ModelsCall} scope, ${AI_SCOPE_ALL} or an ai:<category> scope`, 403, ChatErrorType.PermissionDenied);
    }
  }

  /** The checks before a call that names a model: scope, rate, model, output cap, daily spend. */
  private async admit(ctx: ModelApiContext, model: string, maxOutput: number | null | undefined): Promise<void> {
    this.scope(ctx);
    const limits = ctx.limits ?? null;
    if (limits === null || ctx.tokenId === null) {
      return;
    }
    if (limits.requestsPerMinute !== null) {
      const decision = this.limiter.take(ctx.tokenId, limits.requestsPerMinute);
      if (!decision.allowed) {
        throw new ModelApiError(AiErrorCode.RateLimited, `over ${limits.requestsPerMinute} requests a minute`, 429, ChatErrorType.RateLimitExceeded, decision.retryAfterSeconds);
      }
    }
    if (!modelAllowed(limits.allowedModels, model)) {
      throw new ModelApiError(AiErrorCode.ModelNotAllowed, `the token may not call ${model}`, 403, ChatErrorType.PermissionDenied);
    }
    if (limits.maxOutputTokens !== null && maxOutput != null && maxOutput > limits.maxOutputTokens) {
      throw new ModelApiError(AiErrorCode.OutputLimitExceeded, `the token allows at most ${limits.maxOutputTokens} output tokens a call`, 400, ChatErrorType.MaxTokensExceeded);
    }
    if (limits.dailyUsd !== null && (await this.records.spentSince(ctx.tokenId, startOfUtcDay(this.now()))) >= limits.dailyUsd) {
      throw new ModelApiError(AiErrorCode.DailySpendReached, `the token spent its ${limits.dailyUsd} USD for today`, 402, ChatErrorType.PaymentRequired);
    }
  }

  /** The checks of a call with no model (a read): scope only. */
  private readOnly(ctx: ModelApiContext): void {
    this.scope(ctx);
  }

  private async keep(
    ctx: ModelApiContext,
    init: { id: string; kind: ModelApiKind; model: string; usage: Usage; startedAt: number; finish: string | null; streamed: boolean; error?: ModelApiError; request: unknown; response: unknown },
  ): Promise<void> {
    await this.records.put({
      id: init.id,
      tenant: ctx.tenant,
      tokenId: ctx.tokenId,
      callerId: ctx.caller.id,
      purpose: API_PURPOSE,
      kind: init.kind,
      model: init.model,
      provider: providerOf(init.model),
      promptTokens: init.usage.prompt,
      completionTokens: init.usage.completion,
      cachedTokens: init.usage.cached,
      reasoningTokens: init.usage.reasoning,
      costUsd: init.usage.cost,
      latencyMs: Math.max(0, this.now().getTime() - init.startedAt),
      finishReason: init.finish,
      status: init.error === undefined ? "ok" : "failed",
      streamed: init.streamed,
      errorCode: init.error?.code ?? null,
      errorMessage: init.error?.message ?? null,
      createdAt: new Date(init.startedAt),
      request: this.keepBodies ? init.request : null,
      response: this.keepBodies ? init.response : null,
    });
  }

  private watch(call: AiCall, signal: AbortSignal | undefined): void {
    if (signal === undefined) {
      return;
    }
    if (signal.aborted) {
      call.cancel("the client closed the request");
      return;
    }
    signal.addEventListener("abort", () => call.cancel("the client closed the request"), { once: true });
  }

  // -- chat ----------------------------------------------------------------------------------------------------------------

  /** `/chat/completions`: a `ChatResult`, or with `request.stream` the chunks (the stream ends with a usage chunk). Refusals throw before anything is sent. */
  async chat(request: ChatRequest, ctx: ModelApiContext): Promise<ChatResult | AsyncIterable<ChatStreamChunk>> {
    const maxOutput = (request as { max_completion_tokens?: number | null; max_tokens?: number | null }).max_completion_tokens ?? (request as { max_tokens?: number | null }).max_tokens;
    await this.admit(ctx, request.model ?? "", maxOutput);
    return request.stream === true ? this.chatStream(request, ctx) : await this.chatOnce(request, ctx, ModelApiKind.Chat);
  }

  private async chatOnce(request: ChatRequest, ctx: ModelApiContext, kind: ModelApiKind): Promise<ChatResult> {
    const id = `${GENERATION_ID_PREFIX}${newId()}`;
    const startedAt = this.now().getTime();
    const model = request.model ?? "";
    const call = this.options.client.generate({ ...request, stream: false }, { caller: ctx.caller });
    this.watch(call, ctx.signal);
    const turn = await call;
    if (isAiCallError(turn)) {
      const error = modelApiErrorOf(turn);
      await this.keep(ctx, { id, kind, model, usage: NO_USAGE, startedAt, finish: null, streamed: false, error, request, response: null });
      throw error;
    }
    const result = chatResultOf(turn, { id, model, created: Math.floor(startedAt / 1000) });
    await this.keep(ctx, { id, kind, model, usage: usageOfTurn(turn), startedAt, finish: finishReasonOf(turn.stopReason), streamed: false, request, response: result });
    return result;
  }

  private async *chatStream(request: ChatRequest, ctx: ModelApiContext): AsyncGenerator<ChatStreamChunk> {
    const id = `${GENERATION_ID_PREFIX}${newId()}`;
    const startedAt = this.now().getTime();
    const model = request.model ?? "";
    const head = { id, model, created: Math.floor(startedAt / 1000) };
    const call = this.options.client.generate({ ...request, stream: true }, { caller: ctx.caller, stream: true });
    this.watch(call, ctx.signal);
    const toolIndex = new Map<number, number>();
    const text: string[] = [];
    let usage = NO_USAGE;
    let stop: AiTurn["stopReason"] = AiStopReason.EndTurn;
    let failure: ModelApiError | undefined;
    let first = true;
    try {
      for await (const event of call as AsyncIterable<AiStreamEvent>) {
        if (isAiCallError(event)) {
          failure = modelApiErrorOf(event);
          yield { ...chunkOf(head, {}, "error"), error: { code: failure.status, message: failure.message, metadata: { error_type: failure.errorType } } } as ChatStreamChunk;
          break;
        }
        if ("stopReason" in event && "message" in event) {
          usage = usageOfTurn(event);
          stop = event.stopReason;
          continue;
        }
        const role = first ? { role: "assistant" } : {};
        first = false;
        switch (event.kind) {
          case "text":
            text.push(event.text);
            yield chunkOf(head, { ...role, content: event.text });
            break;
          case "reasoning":
            if (event.text !== "") {
              yield chunkOf(head, { ...role, reasoning: event.text });
            }
            break;
          case "tool_use_start": {
            const index = toolIndex.size;
            toolIndex.set(event.index, index);
            yield chunkOf(head, { ...role, tool_calls: [{ index, id: event.toolUseId, type: "function", function: { name: event.name, arguments: "" } }] });
            break;
          }
          case "tool_use_input":
            yield chunkOf(head, { tool_calls: [{ index: toolIndex.get(event.index) ?? 0, function: { arguments: event.partialJson } }] });
            break;
          case "content_stop":
          case "message_stop":
          case "usage":
          case "unrecognised":
            break;
          default:
            ignoreUnknown(event);
        }
      }
      if (failure === undefined) {
        yield chunkOf(head, {}, finishReasonOf(stop));
        yield { id, object: "chat.completion.chunk", created: head.created, model, choices: [], usage: { prompt_tokens: usage.prompt, completion_tokens: usage.completion, total_tokens: usage.prompt + usage.completion, ...(usage.cost === null ? {} : { cost: usage.cost }) } } as ChatStreamChunk;
      }
    } finally {
      // a consumer that stops reading stops the model; the record is kept either way
      call.cancel("the consumer stopped reading");
      await this.keep(ctx, { id, kind: ModelApiKind.Chat, model, usage, startedAt, finish: failure === undefined ? finishReasonOf(stop) : null, streamed: true, ...(failure === undefined ? {} : { error: failure }), request, response: { completion: text.join("") } });
    }
  }

  // -- responses and messages (converted over chat) --------------------------------------------------------------------------

  private convert(fn: () => { request: ChatRequest; dropped: readonly Dropped[] }): { request: ChatRequest; dropped: readonly Dropped[] } {
    try {
      return fn();
    } catch (error) {
      if (error instanceof UnsupportedFields) {
        throw new ModelApiError(AiErrorCode.InvalidRequest, error.message, 400, ChatErrorType.InvalidRequest);
      }
      throw error;
    }
  }

  /** `/responses` (text subset, not streamed): fields that cannot be carried are a 400; hints are dropped and listed in `dropped`. */
  async responses(request: ResponsesRequest, ctx: ModelApiContext): Promise<Reported<ResponsesResult>> {
    if (request.stream === true) {
      throw new ModelApiError(AiErrorCode.InvalidRequest, "responses: stream is not supported on this API yet", 400, ChatErrorType.InvalidRequest);
    }
    const { request: chat, dropped } = this.convert(() => responsesToChat(request));
    await this.admit(ctx, chat.model ?? "", request.max_output_tokens);
    const result = await this.chatOnce(chat, ctx, ModelApiKind.Responses);
    return { result: responsesResultOf(result, request, Math.floor(this.now().getTime() / 1000)), dropped };
  }

  /** `/messages` (text subset, not streamed): as `responses`. */
  async messages(request: MessagesRequest, ctx: ModelApiContext): Promise<Reported<MessagesResult>> {
    if (request.stream === true) {
      throw new ModelApiError(AiErrorCode.InvalidRequest, "messages: stream is not supported on this API yet", 400, ChatErrorType.InvalidRequest);
    }
    const { request: chat, dropped } = this.convert(() => messagesToChat(request));
    await this.admit(ctx, chat.model ?? "", request.max_tokens);
    const result = await this.chatOnce(chat, ctx, ModelApiKind.Messages);
    return { result: messagesResultOf(result), dropped };
  }

  // -- embeddings, rerank, decisions -------------------------------------------------------------------------------------------

  /** `/embeddings`: text inputs, float vectors. */
  async embeddings(request: EmbeddingsRequest, ctx: ModelApiContext): Promise<Record<string, unknown>> {
    await this.admit(ctx, request.model, null);
    const input = request.input;
    const inputs = typeof input === "string" ? [input] : Array.isArray(input) && input.every((item) => typeof item === "string") ? (input as string[]) : null;
    if (inputs === null) {
      throw new ModelApiError(AiErrorCode.InvalidRequest, "embeddings: only a text or a list of texts is supported", 400, ChatErrorType.InvalidRequest);
    }
    if (request.encoding_format !== undefined && request.encoding_format !== "float") {
      throw new ModelApiError(AiErrorCode.InvalidRequest, "embeddings: only encoding_format float is supported", 400, ChatErrorType.InvalidRequest);
    }
    const id = `${GENERATION_ID_PREFIX}${newId()}`;
    const startedAt = this.now().getTime();
    const call = this.options.client.embed(request.model, inputs, request.dimensions === undefined ? {} : { dimensions: request.dimensions });
    this.watch(call, ctx.signal);
    const turn = await call;
    if (isAiCallError(turn)) {
      const error = modelApiErrorOf(turn);
      await this.keep(ctx, { id, kind: ModelApiKind.Embeddings, model: request.model, usage: NO_USAGE, startedAt, finish: null, streamed: false, error, request, response: null });
      throw error;
    }
    const vectors = turn.message.content.filter((part) => part.kind === AiContentKind.Embedding) as { vector: readonly number[] }[];
    const usage = usageOfTurn(turn);
    const body = {
      id,
      object: "list",
      model: request.model,
      data: vectors.map((part, index) => ({ object: "embedding", index, embedding: [...part.vector] })),
      usage: { prompt_tokens: usage.prompt, total_tokens: usage.prompt, ...(usage.cost === null ? {} : { cost: usage.cost }) },
    };
    await this.keep(ctx, { id, kind: ModelApiKind.Embeddings, model: request.model, usage, startedAt, finish: null, streamed: false, request, response: { count: vectors.length } });
    return body;
  }

  /** `/rerank`. */
  async rerank(request: RerankRequest, ctx: ModelApiContext): Promise<RerankResult> {
    await this.admit(ctx, request.model, null);
    const id = `${GENERATION_ID_PREFIX}${newId()}`;
    const startedAt = this.now().getTime();
    const result = await this.options.client.rerank(request, ctx.signal);
    if (isAiCallError(result)) {
      const error = modelApiErrorOf(result);
      await this.keep(ctx, { id, kind: ModelApiKind.Rerank, model: request.model, usage: NO_USAGE, startedAt, finish: null, streamed: false, error, request, response: null });
      throw error;
    }
    const usage: Usage = { ...NO_USAGE, prompt: result.usage?.total_tokens ?? 0, cost: result.usage?.cost ?? null };
    await this.keep(ctx, { id, kind: ModelApiKind.Rerank, model: request.model, usage, startedAt, finish: null, streamed: false, request, response: result });
    return { ...result, id: result.id ?? id };
  }

  /** `/systemone` and `/api/alpha/decisions`. */
  async decide(request: DecisionsRequest, ctx: ModelApiContext): Promise<DecisionsResult> {
    await this.admit(ctx, request.model, null);
    const id = `${GENERATION_ID_PREFIX}${newId()}`;
    const startedAt = this.now().getTime();
    const result = await this.options.client.decide(request, ctx.signal);
    if (isAiCallError(result)) {
      const error = modelApiErrorOf(result);
      await this.keep(ctx, { id, kind: ModelApiKind.Decisions, model: request.model, usage: NO_USAGE, startedAt, finish: null, streamed: false, error, request, response: null });
      throw error;
    }
    const usage: Usage = { ...NO_USAGE, prompt: result.usage.input_tokens, completion: result.usage.output_tokens, cost: result.usage.cost ?? null };
    await this.keep(ctx, { id, kind: ModelApiKind.Decisions, model: request.model, usage, startedAt, finish: null, streamed: false, request, response: result });
    return { ...result, id: result.id ?? id };
  }

  /** `/ai/extractions`. */
  async extract(request: ExtractionsRequest, ctx: ModelApiContext): Promise<ExtractionsResult> {
    await this.admit(ctx, request.model, null);
    const id = `${GENERATION_ID_PREFIX}${newId()}`;
    const startedAt = this.now().getTime();
    const result = await this.options.client.extract(request, ctx.signal);
    if (isAiCallError(result)) {
      const error = modelApiErrorOf(result);
      await this.keep(ctx, { id, kind: ModelApiKind.Extractions, model: request.model, usage: NO_USAGE, startedAt, finish: null, streamed: false, error, request, response: null });
      throw error;
    }
    const usage: Usage = { ...NO_USAGE, prompt: result.usage.input_tokens, completion: result.usage.output_tokens, cost: result.usage.cost ?? null };
    await this.keep(ctx, { id, kind: ModelApiKind.Extractions, model: request.model, usage, startedAt, finish: null, streamed: false, request, response: result });
    return { ...result, id: result.id ?? id };
  }

  // -- images, video, speech, transcription (OpenRouter pass-through) ------------------------------------------------------------

  /** One media call: the client call, one record on success and on error, the answer with its generation id. */
  private async media<T>(
    ctx: ModelApiContext,
    init: { kind: ModelApiKind; model: string; request: unknown; run: () => Promise<MediaAnswer<T> | AiCallError>; usage: (result: T) => Usage; response: (result: T) => unknown },
  ): Promise<{ answer: MediaAnswer<T>; id: string }> {
    const id = `${GENERATION_ID_PREFIX}${newId()}`;
    const startedAt = this.now().getTime();
    const answer = await init.run();
    if (isAiCallError(answer)) {
      const error = modelApiErrorOf(answer);
      await this.keep(ctx, { id, kind: init.kind, model: init.model, usage: NO_USAGE, startedAt, finish: null, streamed: false, error, request: init.request, response: null });
      throw error;
    }
    await this.keep(ctx, { id, kind: init.kind, model: init.model, usage: init.usage(answer.result), startedAt, finish: null, streamed: false, request: init.request, response: init.response(answer.result) });
    return { answer, id };
  }

  private async remember(ctx: ModelApiContext, kind: ModelApiJob["kind"], jobId: string, model: string, generationId: string, answer: MediaAnswer<unknown>): Promise<void> {
    await this.jobs.put({ tenant: ctx.tenant, kind, jobId, address: `${answer.providerId}:${answer.model}`, model, generationId, tokenId: ctx.tokenId, settled: false });
  }

  private async job(kind: ModelApiJob["kind"], jobId: string, ctx: ModelApiContext): Promise<ModelApiJob> {
    this.readOnly(ctx);
    const job = await this.jobs.get(ctx.tenant, kind, jobId);
    if (job === null || (job.tokenId !== null && ctx.tokenId !== null && job.tokenId !== ctx.tokenId)) {
      throw new ModelApiError(AiErrorCode.GenerationNotFound, `no job ${jobId}`, 404, ChatErrorType.NotFound);
    }
    return job;
  }

  /** A poll that first sees the job completed adds its cost to the creating record. */
  private async settle(job: ModelApiJob, status: string, cost: number | null | undefined): Promise<void> {
    if (job.settled || status !== "completed") {
      return;
    }
    await this.jobs.put({ ...job, settled: true });
    const row = await this.records.get(job.tenant, job.generationId);
    if (row !== null && cost != null) {
      await this.records.put({ ...row, costUsd: cost });
    }
  }

  private usageOfImage(usage: { prompt_tokens: number; completion_tokens: number; cost?: number | null } | undefined): Usage {
    return usage === undefined ? NO_USAGE : { ...NO_USAGE, prompt: usage.prompt_tokens, completion: usage.completion_tokens, cost: usage.cost ?? null };
  }

  /** `POST /images`: the JSON answer; `stream: true` is a 400. */
  async image(request: ImageGenerationRequest, ctx: ModelApiContext): Promise<Generated<ImageGenerationResponse>> {
    if (request.stream === true) {
      throw new ModelApiError(AiErrorCode.InvalidRequest, "images: stream is not supported on this API yet", 400, ChatErrorType.InvalidRequest);
    }
    await this.admit(ctx, request.model, null);
    const { answer, id } = await this.media(ctx, { kind: ModelApiKind.Image, model: request.model, request, run: () => this.options.client.imageWire(request, ctx.signal), usage: (r) => this.usageOfImage(r.usage), response: (r) => ({ images: r.data.length }) });
    return { result: answer.result, generationId: id };
  }

  /** `POST /images/jobs`: the provider's job object (202). */
  async imageJobCreate(request: ImageGenerationRequest, ctx: ModelApiContext): Promise<Generated<ImageGenerationJobResponse>> {
    await this.admit(ctx, request.model, null);
    const { answer, id } = await this.media(ctx, { kind: ModelApiKind.ImageJob, model: request.model, request, run: () => this.options.client.imageJobCreate(request, ctx.signal), usage: (r) => this.usageOfImage(r.usage), response: (r) => r });
    await this.remember(ctx, ModelApiKind.ImageJob, answer.result.id, request.model, id, answer);
    return { result: answer.result, generationId: id };
  }

  /** `GET /images/jobs/{jobId}`: asked of the provider that owns the job; answers the creating call's generation id. */
  async imageJobGet(jobId: string, ctx: ModelApiContext): Promise<Generated<ImageGenerationJobResponse>> {
    const job = await this.job(ModelApiKind.ImageJob, jobId, ctx);
    const answer = await this.options.client.imageJobGet(job.address, jobId, ctx.signal);
    if (isAiCallError(answer)) {
      throw modelApiErrorOf(answer);
    }
    await this.settle(job, answer.result.status, answer.result.usage?.cost);
    return { result: answer.result, generationId: job.generationId };
  }

  /** `POST /videos`: the provider's job object (202). */
  async videoCreate(request: VideoGenerationRequest, ctx: ModelApiContext): Promise<Generated<VideoGenerationResponse>> {
    await this.admit(ctx, request.model, null);
    const { answer, id } = await this.media(ctx, { kind: ModelApiKind.Video, model: request.model, request, run: () => this.options.client.videoCreate(request, ctx.signal), usage: (r) => ({ ...NO_USAGE, cost: r.usage?.cost ?? null }), response: (r) => r });
    await this.remember(ctx, ModelApiKind.Video, answer.result.id, request.model, id, answer);
    return { result: answer.result, generationId: id };
  }

  /** `GET /videos/{jobId}`. */
  async videoGet(jobId: string, ctx: ModelApiContext): Promise<Generated<VideoGenerationResponse>> {
    const job = await this.job(ModelApiKind.Video, jobId, ctx);
    const answer = await this.options.client.videoGet(job.address, jobId, ctx.signal);
    if (isAiCallError(answer)) {
      throw modelApiErrorOf(answer);
    }
    await this.settle(job, answer.result.status, answer.result.usage?.cost);
    return { result: answer.result, generationId: job.generationId };
  }

  /** `GET /videos/{jobId}/content`: the file with its content type. */
  async videoContent(jobId: string, ctx: ModelApiContext): Promise<Generated<MediaBytes>> {
    const job = await this.job(ModelApiKind.Video, jobId, ctx);
    const answer = await this.options.client.videoContent(job.address, jobId, ctx.signal);
    if (isAiCallError(answer)) {
      throw modelApiErrorOf(answer);
    }
    return { result: answer.result, generationId: job.generationId };
  }

  /** `POST /audio/speech`: the audio bytes and their content type. */
  async speech(request: SpeechRequest, ctx: ModelApiContext): Promise<Generated<MediaBytes>> {
    await this.admit(ctx, request.model, null);
    const { answer, id } = await this.media(ctx, { kind: ModelApiKind.Speech, model: request.model, request, run: () => this.options.client.speechWire(request, ctx.signal), usage: () => NO_USAGE, response: (r) => ({ bytes: r.bytes.byteLength, content_type: r.contentType }) });
    return { result: answer.result, generationId: id };
  }

  /** `POST /audio/transcriptions`: a JSON request or a multipart upload (`TranscribeUpload`). */
  async transcribe(request: TranscribeRequest, ctx: ModelApiContext): Promise<Generated<STTResponse>> {
    await this.admit(ctx, request.model, null);
    // the audio bytes are not kept with the record
    const kept = isTranscribeUpload(request) ? { ...request, file: { filename: request.file.filename, contentType: request.file.contentType, bytes: request.file.bytes.byteLength } } : request;
    const { answer, id } = await this.media(ctx, {
      kind: ModelApiKind.Transcription,
      model: request.model,
      request: kept,
      run: () => this.options.client.transcribeWire(request, ctx.signal),
      usage: (r) => ({ ...NO_USAGE, prompt: r.usage?.input_tokens ?? 0, completion: r.usage?.output_tokens ?? 0, cost: r.usage?.cost ?? null }),
      response: (r) => ({ text: r.text }),
    });
    return { result: answer.result, generationId: id };
  }

  // -- models and generations --------------------------------------------------------------------------------------------------

  /** `/models`: the offerings the token may call (its `allowedModels` filters the list), in the spec's `ModelsListResponse`. */
  async listModels(query: ModelsQuery, ctx: ModelApiContext): Promise<Record<string, unknown>> {
    this.readOnly(ctx);
    const wanted = query.output_modalities === undefined || query.output_modalities === "all" ? null : query.output_modalities.split(",").map((item) => item.trim());
    const offerings = (await this.options.offerings()).filter((offering) => {
      const outputs = [...offering.capabilities.output.modalities].map(String);
      return modelAllowed(ctx.limits?.allowedModels, modelIdOf(offering)) && (wanted === null || wanted.some((kind) => outputs.includes(kind)));
    });
    const offset = query.offset ?? 0;
    const page = offerings.slice(offset, offset + (query.limit ?? 500));
    return { data: page.map((offering) => modelOf(offering)), links: { next: null }, total_count: offerings.length };
  }

  /**
   * `GET <kind>/models`: the `/models` list narrowed to the offerings that produce that kind. The four media kinds answer in the
   * spec's own list shape (`ImageModelsListResponse` and the like).
   */
  async listModelsOfKind(kind: ModelsKind, query: Omit<ModelsQuery, "output_modalities">, ctx: ModelApiContext): Promise<Record<string, unknown>> {
    if (kind === ModelApiKind.Embeddings || kind === ModelApiKind.Rerank) {
      return await this.listModels({ ...query, output_modalities: kind }, ctx);
    }
    this.readOnly(ctx);
    const items = (await this.options.offerings())
      .filter((offering) => modelAllowed(ctx.limits?.allowedModels, modelIdOf(offering)))
      .map((offering) => kindModelOf(kind, offering))
      .filter((item) => item !== null);
    const offset = query.offset ?? 0;
    return { data: items.slice(offset, offset + (query.limit ?? 500)) };
  }

  /** `/models/{author}/{slug}/endpoints`: a typed 404 when no offering is listed under that card id. */
  async modelEndpoints(author: string, slug: string, ctx: ModelApiContext): Promise<Record<string, unknown>> {
    this.readOnly(ctx);
    const id = `${author}/${slug}`;
    const offerings = (await this.options.offerings()).filter((offering) => modelIdOf(offering) === id || offering.address === id);
    if (offerings.length === 0 || !modelAllowed(ctx.limits?.allowedModels, id)) {
      throw new ModelApiError(AiErrorCode.UnsupportedModel, `no model ${id}`, 404, ChatErrorType.NotFound);
    }
    return { data: endpointsOf(id, offerings) };
  }

  private async record(id: string, ctx: ModelApiContext): Promise<ModelApiRecord> {
    this.readOnly(ctx);
    const row = await this.records.get(ctx.tenant, id);
    if (row === null || (row.tokenId !== null && ctx.tokenId !== null && row.tokenId !== ctx.tokenId)) {
      throw new ModelApiError(AiErrorCode.GenerationNotFound, `no generation ${id}`, 404, ChatErrorType.NotFound);
    }
    return row;
  }

  /** `/generation?id=`: the spec's `GenerationResponse`, built from the record. */
  async generation(id: string, ctx: ModelApiContext): Promise<Record<string, unknown>> {
    const row = await this.record(id, ctx);
    return {
      data: {
        id: row.id,
        api_type: apiTypeOf(row.kind),
        app_id: null,
        cache_discount: null,
        cancelled: false,
        created_at: row.createdAt.toISOString(),
        data_region: "global",
        external_user: null,
        finish_reason: row.finishReason,
        generation_time: row.latencyMs,
        http_referer: null,
        is_byok: false,
        latency: row.latencyMs,
        model: row.model,
        moderation_latency: null,
        native_finish_reason: row.finishReason,
        native_tokens_cached: row.cachedTokens,
        native_tokens_completion: row.completionTokens,
        native_tokens_completion_images: null,
        native_tokens_prompt: row.promptTokens,
        native_tokens_reasoning: row.reasoningTokens,
        num_fetches: null,
        num_input_audio_prompt: null,
        num_media_completion: null,
        num_media_prompt: null,
        num_search_results: null,
        origin: row.purpose,
        preset_id: null,
        provider_name: row.provider,
        provider_responses: null,
        router: null,
        service_tier: null,
        streamed: row.streamed,
        tokens_completion: row.completionTokens,
        tokens_prompt: row.promptTokens,
        total_cost: row.costUsd ?? 0,
        upstream_id: null,
        upstream_inference_cost: null,
        usage: row.costUsd ?? 0,
        user_agent: null,
        web_search_engine: null,
        workspace_id: null,
      },
    };
  }

  /** `/generation/content?id=`: the spec's `GenerationContentResponse`; the bodies are null when the seam keeps none. */
  async generationContent(id: string, ctx: ModelApiContext): Promise<Record<string, unknown>> {
    const row = await this.record(id, ctx);
    const request = row.request as { messages?: unknown[]; prompt?: string } | null;
    const response = row.response as { choices?: { message?: { content?: unknown; reasoning?: unknown } }[]; completion?: string } | null;
    const message = response?.choices?.[0]?.message;
    const completion = typeof message?.content === "string" ? message.content : (response?.completion ?? null);
    return {
      data: {
        error: row.status === "ok" ? null : { message: row.errorMessage, previous_errors: [], provider_name: row.provider, raw: null, status: null },
        input: typeof request?.prompt === "string" ? { prompt: request.prompt } : { messages: request?.messages ?? [] },
        output: { completion, reasoning: typeof message?.reasoning === "string" ? message.reasoning : null },
      },
    };
  }
}
