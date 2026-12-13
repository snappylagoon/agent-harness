import { AI_SCOPE_ALL, AI_SCOPES, AiErrorCode, ChatErrorType, RESERVED_KINDS, capabilities, kindById, newId, type AiKindRow, type ChatRequest, type MediaBytes, type TranscribeUpload } from "@agent-harness/core";
import { GENERATION_ID_PREFIX, ModelApiKind } from "@agent-harness/host";
import type { EmbeddingsRequest, Generated, IHost, ModelApiContext, ModelsKind } from "@agent-harness/host";
import * as openrouter from "@agent-harness/openrouter";
import { AI_PREFIX, HEADER_PROTOCOL_VERSION, Scope, WireErrorCode } from "@agent-harness/protocol";
import type * as z from "zod";

import { authenticate, bearerToken, scopeAllows } from "../Auth";
import type { ApiCaller } from "../Auth";
import { ApiError } from "../Errors";
import { REQUEST_ID, baseHeaders, corsHeaders, jsonBody } from "../Rest";
import type { RequestLog, RestOptions } from "../Rest";
import { envelope, invalidResponse, v1Failure } from "./Errors";
import type { V1Failure } from "./Errors";
import { HEADER_DROPPED_FIELDS, HEADER_GENERATION_ID, HEADER_REQUEST_ID, SSE_CONTENT_TYPE, V1Path, V1RouteId } from "./Paths";
import { sseBody, withFirst } from "./Sse";

// The model API routes under `AI_PREFIX`: each authenticates the bearer token, checks the scope (`models:call`, `ai:*` or the `ai:<category>` of the kind), validates the body with the
// spec's schema, calls `host.modelApi`, and answers in the spec's shape. A route holds no storage and no provider knowledge.

export type V1Options = {
  /** `: keep-alive` comment lines on a stream while the model is silent (default 15 s; 0 or less: none). */
  readonly keepAliveMs?: number;
  /** Parse every emitted body with the spec's response schema; a mismatch is a 502 (default true). */
  readonly validateResponses?: boolean;
};

export type V1Deps = {
  readonly host: IHost;
  readonly options: RestOptions;
  readonly closing: () => boolean;
  readonly peer: (request: Request) => string | null;
  readonly v1?: V1Options;
};

export const DEFAULT_KEEP_ALIVE_MS = 15_000;

type Route = { readonly id: V1RouteId; readonly verb: "GET" | "POST"; readonly pattern: RegExp; readonly names: readonly string[]; /** The kinds-table row a kind route serves; null for a discovery route. */ readonly kind: AiKindRow | null };

const compile = (id: V1RouteId, verb: "GET" | "POST", path: string, kindId: string | null = null): Route => {
  const names: string[] = [];
  const source = path
    .split("/")
    .map((segment) => {
      const match = /^\{([A-Za-z_]+)\}$/.exec(segment);
      if (match === null) {
        return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }
      names.push(match[1]!);
      return "([^/]+)";
    })
    .join("/");
  return { id, verb, pattern: new RegExp(`^${source}$`), names, kind: kindId === null ? null : kindById(kindId) };
};

export const V1_ROUTES: readonly Route[] = [
  compile(V1RouteId.Chat, "POST", V1Path.ChatCompletions, "chat"),
  compile(V1RouteId.Responses, "POST", V1Path.Responses, "responses"),
  compile(V1RouteId.Messages, "POST", V1Path.Messages, "messages"),
  compile(V1RouteId.Embeddings, "POST", V1Path.Embeddings, "embedding"),
  compile(V1RouteId.EmbeddingsModels, "GET", V1Path.EmbeddingsModels),
  compile(V1RouteId.Rerank, "POST", V1Path.Rerank, "rerank"),
  compile(V1RouteId.RerankModels, "GET", V1Path.RerankModels),
  compile(V1RouteId.Systemone, "POST", V1Path.Systemone, "decision"),
  compile(V1RouteId.Decisions, "POST", V1Path.Decisions, "decision"),
  compile(V1RouteId.Extractions, "POST", V1Path.Extractions, "extraction"),
  // the literal `models` routes come before the `{jobId}` ones: a job id named `models` is never matched
  compile(V1RouteId.Images, "POST", V1Path.Images, "image"),
  compile(V1RouteId.ImagesJobs, "POST", V1Path.ImagesJobs, "image"),
  compile(V1RouteId.ImagesModels, "GET", V1Path.ImagesModels, "image"),
  compile(V1RouteId.ImagesJob, "GET", V1Path.ImagesJob, "image"),
  compile(V1RouteId.Videos, "POST", V1Path.Videos, "video"),
  compile(V1RouteId.VideosModels, "GET", V1Path.VideosModels, "video"),
  compile(V1RouteId.Video, "GET", V1Path.Video, "video"),
  compile(V1RouteId.VideoContent, "GET", V1Path.VideoContent, "video"),
  compile(V1RouteId.Speech, "POST", V1Path.Speech, "speech"),
  compile(V1RouteId.SpeechModels, "GET", V1Path.SpeechModels, "speech"),
  compile(V1RouteId.Transcriptions, "POST", V1Path.Transcriptions, "transcription"),
  compile(V1RouteId.TranscriptionsModels, "GET", V1Path.TranscriptionsModels, "transcription"),
  compile(V1RouteId.Models, "GET", V1Path.Models),
  compile(V1RouteId.ModelEndpoints, "GET", V1Path.ModelEndpoints),
  compile(V1RouteId.Generation, "GET", V1Path.Generation),
  compile(V1RouteId.GenerationContent, "GET", V1Path.GenerationContent),
  compile(V1RouteId.Capabilities, "GET", V1Path.Capabilities),
];

/** The reserved kind a path belongs to (its path or anything below it), for the 501 answer; null for none. */
export function reservedKindOf(path: string): AiKindRow | null {
  if (!path.startsWith(`${AI_PREFIX}/`)) {
    return null;
  }
  const suffix = path.slice(AI_PREFIX.length + 1).replace(/\/+$/, "");
  return RESERVED_KINDS.find((row) => row.paths.some((own) => suffix === own || suffix.startsWith(`${own}/`))) ?? null;
}

export type V1Match = { readonly route: Route; readonly params: Readonly<Record<string, string>> } | { readonly allowed: readonly string[] } | { readonly reserved: AiKindRow } | null;

/** The route of a method and a path; the verbs the path does have when the method is not one of them; null for no such path. */
export function matchV1(method: string, path: string): V1Match {
  // a reserved path wins over a `{jobId}` route: `videos/extensions` is the reserved kind, never a job named extensions
  const reserved = reservedKindOf(path);
  if (reserved !== null) {
    return { reserved };
  }
  const allowed = new Set<string>();
  for (const route of V1_ROUTES) {
    const match = route.pattern.exec(path);
    if (match === null) {
      continue;
    }
    if (route.verb === method) {
      const params: Record<string, string> = {};
      for (const [index, name] of route.names.entries()) {
        try {
          params[name] = decodeURIComponent(match[index + 1]!);
        } catch {
          throw new ApiError(WireErrorCode.InvalidParams, `the path parameter ${name} is not valid`);
        }
      }
      return { route, params };
    }
    allowed.add(route.verb);
  }
  return allowed.size > 0 ? { allowed: [...allowed] } : null;
}

/** Whether a path is under the model API prefix (any verb, known or not), so the server hands it to `handleV1`. */
export const isV1Path = (path: string): boolean => path === AI_PREFIX || path.startsWith(`${AI_PREFIX}/`);

// -- the response builders ---------------------------------------------------------------------------------------------------------

type Ids = { readonly requestId: string; generationId: string };

function headersOf(ids: Ids, contentType: string): Headers {
  const headers = baseHeaders(ids.requestId);
  headers.delete(HEADER_PROTOCOL_VERSION);
  headers.set(HEADER_GENERATION_ID, ids.generationId);
  headers.set("Content-Type", contentType);
  return headers;
}

const jsonOf = (body: unknown, status: number, ids: Ids, extra: Record<string, string> = {}): Response => {
  const headers = headersOf(ids, "application/json");
  for (const [name, value] of Object.entries(extra)) {
    headers.set(name, value);
  }
  return new Response(JSON.stringify(body), { status, headers });
};

function failureOf(failure: V1Failure, ids: Ids, extra: Record<string, string> = {}): Response {
  return jsonOf(failure.body, failure.status, ids, failure.retryAfterSeconds === undefined ? extra : { ...extra, "Retry-After": String(Math.max(1, Math.ceil(failure.retryAfterSeconds))) });
}

// -- the routes ---------------------------------------------------------------------------------------------------------------------

type Call = {
  readonly request: Request;
  readonly host: IHost;
  readonly ctx: ModelApiContext;
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  readonly options: RestOptions;
  readonly ids: Ids;
  readonly keepAliveMs: number;
  readonly validate: boolean;
};

/** Parse a body with the spec's request schema: a mismatch is a 400 with the issues in the message. */
function parseWith<T>(schema: z.ZodType, body: unknown): T {
  return schema.parse(body) as T;
}

/** An emitted body checked against the spec's response schema (when asked); the answer carries the generation id the body names. */
function emit(call: Call, schema: z.ZodType, body: unknown, what: string, extra: Record<string, string> = {}): Response {
  if (call.validate) {
    const checked = schema.safeParse(body);
    if (!checked.success) {
      console.error(`api: the ${what} does not match its schema: ${checked.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`);
      return failureOf(invalidResponse(what), call.ids);
    }
  }
  const id = (body as { id?: unknown } | null)?.id;
  if (typeof id === "string" && id.startsWith(GENERATION_ID_PREFIX)) {
    call.ids.generationId = id;
  }
  return jsonOf(body, 200, call.ids, extra);
}

function droppedHeader(dropped: readonly { readonly field: string }[]): Record<string, string> {
  return dropped.length === 0 ? {} : { [HEADER_DROPPED_FIELDS]: dropped.map((item) => item.field).join(",") };
}

function integerQuery(query: URLSearchParams, name: string): number | undefined {
  const raw = query.get(name);
  if (raw === null || raw === "") {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new ApiError(WireErrorCode.InvalidParams, `${name} must be a non-negative integer`);
  }
  return value;
}

function generationId(query: URLSearchParams): string {
  const id = query.get("id");
  if (id === null || !/^gen-[0-9A-Za-z-]+$/.test(id)) {
    throw new ApiError(WireErrorCode.InvalidParams, "id must be a generation id (gen-...)");
  }
  return id;
}

async function chat(call: Call): Promise<Response> {
  const body = parseWith<ChatRequest>(openrouter.zChatRequest, await jsonBody(call.request, call.options.jsonBytes));
  const answer = await call.host.modelApi.chat(body, call.ctx);
  if (!(Symbol.asyncIterator in answer)) {
    return emit(call, openrouter.zChatResult, answer, "chat completion");
  }
  const iterator = answer[Symbol.asyncIterator]();
  // the first chunk is read before the response starts: a refusal is then a status, and the generation id is the one of the record
  const first = await iterator.next();
  if (first.done !== true && typeof first.value.id === "string") {
    call.ids.generationId = first.value.id;
  }
  const created = Math.floor(Date.now() / 1000);
  const source = first.done === true ? iterator : withFirst(first.value, iterator);
  const checked = (async function* (): AsyncGenerator<unknown> {
    try {
      for (;;) {
        const next = await source.next();
        if (next.done === true) {
          return;
        }
        if (call.validate && !openrouter.zChatStreamChunk.safeParse(next.value).success) {
          throw new Error("a stream chunk does not match its schema");
        }
        yield next.value;
      }
    } finally {
      await source.return?.(undefined);
    }
  })();
  const headers = headersOf(call.ids, SSE_CONTENT_TYPE);
  headers.set("Cache-Control", "no-cache");
  const id = call.ids.generationId;
  const stream = sseBody(checked, {
    keepAliveMs: call.keepAliveMs,
    errorChunk: (error) => {
      const failure = v1Failure(error);
      return { id, object: "chat.completion.chunk", created, model: body.model ?? "", choices: [], error: { code: failure.status, message: failure.body.error.message, metadata: failure.body.error.metadata } };
    },
  });
  return new Response(stream, { status: 200, headers });
}

async function responses(call: Call): Promise<Response> {
  const body = parseWith<openrouter.ResponsesRequest>(openrouter.zResponsesRequest, await jsonBody(call.request, call.options.jsonBytes));
  const { result, dropped } = await call.host.modelApi.responses(body, call.ctx);
  return emit(call, openrouter.zResponsesResult, result, "response", droppedHeader(dropped));
}

async function messages(call: Call): Promise<Response> {
  const body = parseWith<openrouter.MessagesRequest>(openrouter.zMessagesRequest, await jsonBody(call.request, call.options.jsonBytes));
  const { result, dropped } = await call.host.modelApi.messages(body, call.ctx);
  return emit(call, openrouter.zMessagesResult, result, "message", droppedHeader(dropped));
}

async function embeddings(call: Call): Promise<Response> {
  const body = parseWith<EmbeddingsRequest>(openrouter.zEmbeddingsRequest, await jsonBody(call.request, call.options.jsonBytes));
  return emit(call, openrouter.zEmbeddingsResult, await call.host.modelApi.embeddings(body, call.ctx), "embeddings answer");
}

async function rerank(call: Call): Promise<Response> {
  const body = parseWith<openrouter.RerankRequest>(openrouter.zRerankRequest, await jsonBody(call.request, call.options.jsonBytes));
  return emit(call, openrouter.zRerankResult, await call.host.modelApi.rerank(body, call.ctx), "rerank answer");
}

async function extractions(call: Call): Promise<Response> {
  const body = parseWith<openrouter.ExtractionsRequest>(openrouter.zExtractionsRequest, await jsonBody(call.request, call.options.jsonBytes));
  return emit(call, openrouter.zExtractionsResult, await call.host.modelApi.extract(body, call.ctx), "extraction answer");
}

async function decisions(call: Call): Promise<Response> {
  const body = parseWith<openrouter.DecisionsRequest>(openrouter.zDecisionsRequest, await jsonBody(call.request, call.options.jsonBytes));
  return emit(call, openrouter.zDecisionsResult, await call.host.modelApi.decide(body, call.ctx), "decision answer");
}

async function models(call: Call): Promise<Response> {
  const offset = integerQuery(call.query, "offset");
  const limit = integerQuery(call.query, "limit");
  const modalities = call.query.get("output_modalities");
  const answer = await call.host.modelApi.listModels({ ...(offset === undefined ? {} : { offset }), ...(limit === undefined ? {} : { limit }), ...(modalities === null ? {} : { output_modalities: modalities }) }, call.ctx);
  return emit(call, openrouter.zModelsList, answer, "model list");
}

async function modelsOfKind(call: Call, kind: ModelsKind, schema: z.ZodType = openrouter.zModelsList): Promise<Response> {
  const offset = integerQuery(call.query, "offset");
  const limit = integerQuery(call.query, "limit");
  const answer = await call.host.modelApi.listModelsOfKind(kind, { ...(offset === undefined ? {} : { offset }), ...(limit === undefined ? {} : { limit }) }, call.ctx);
  return emit(call, schema, answer, "model list");
}

// -- images, video, speech, transcription (OpenRouter pass-through) ---------------------------------------------------------------

/** A media call's answer: the generation id of its record on the response, the provider's object as the body. */
function emitGenerated<T>(call: Call, schema: z.ZodType, generated: Generated<T>, what: string, status = 200): Response {
  call.ids.generationId = generated.generationId;
  if (call.validate) {
    const checked = schema.safeParse(generated.result);
    if (!checked.success) {
      console.error(`api: the ${what} does not match its schema: ${checked.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`);
      return failureOf(invalidResponse(what), call.ids);
    }
  }
  return jsonOf(generated.result, status, call.ids);
}

/** A binary answer (a video file, spoken audio) with the content type the provider gave. */
function bytesOf(call: Call, generated: Generated<MediaBytes>): Response {
  call.ids.generationId = generated.generationId;
  return new Response(generated.result.bytes as ResponseBody, { status: 200, headers: headersOf(call.ids, generated.result.contentType) });
}

async function images(call: Call): Promise<Response> {
  const body = parseWith<openrouter.ImageGenerationRequest>(openrouter.zImageGenerationRequest, await jsonBody(call.request, call.options.jsonBytes));
  return emitGenerated(call, openrouter.zImageGenerationResponse, await call.host.modelApi.image(body, call.ctx), "image answer");
}

async function imagesJobs(call: Call): Promise<Response> {
  const body = parseWith<openrouter.ImageGenerationRequest>(openrouter.zImageGenerationRequest, await jsonBody(call.request, call.options.jsonBytes));
  return emitGenerated(call, openrouter.zImageGenerationJobResponse, await call.host.modelApi.imageJobCreate(body, call.ctx), "image job", 202);
}

async function imagesJob(call: Call): Promise<Response> {
  return emitGenerated(call, openrouter.zImageGenerationJobResponse, await call.host.modelApi.imageJobGet(call.params["jobId"]!, call.ctx), "image job");
}

async function videos(call: Call): Promise<Response> {
  const body = parseWith<openrouter.VideoGenerationRequest>(openrouter.zVideoGenerationRequest, await jsonBody(call.request, call.options.jsonBytes));
  return emitGenerated(call, openrouter.zVideoGenerationResponse, await call.host.modelApi.videoCreate(body, call.ctx), "video job", 202);
}

async function video(call: Call): Promise<Response> {
  return emitGenerated(call, openrouter.zVideoGenerationResponse, await call.host.modelApi.videoGet(call.params["jobId"]!, call.ctx), "video job");
}

async function videoContent(call: Call): Promise<Response> {
  return bytesOf(call, await call.host.modelApi.videoContent(call.params["jobId"]!, call.ctx));
}

async function speech(call: Call): Promise<Response> {
  const body = parseWith<openrouter.SpeechRequest>(openrouter.zSpeechRequest, await jsonBody(call.request, call.options.jsonBytes));
  return bytesOf(call, await call.host.modelApi.speech(body, call.ctx));
}

/** The bytes of a body, refusing one past `limit` however it announces its length. */
async function readBytes(request: Request, limit: number): Promise<Uint8Array> {
  const tooLarge = (): ApiError => new ApiError(WireErrorCode.PayloadTooLarge, `the upload is larger than ${limit} bytes`, { limit });
  if (Number(request.headers.get("content-length") ?? 0) > limit) {
    throw tooLarge();
  }
  if (request.body === null) {
    return new Uint8Array();
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** The body a `Response` takes (the DOM `BodyInit` is not in this package's lib). */
type ResponseBody = ConstructorParameters<typeof Response>[0];

/** The parts of a multipart form in the spec's types: `true`/`false` and numbers are read as such, a `name[]` part collects its values. */
function formFields(form: { entries(): Iterable<[string, unknown]> }): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [name, value] of form.entries()) {
    if (typeof value !== "string") {
      fields[name] = value;
    } else if (name.endsWith("[]")) {
      fields[name] = [...((fields[name] as string[] | undefined) ?? []), value];
    } else if (name === "diarize") {
      fields[name] = value === "true" ? true : value === "false" ? false : value;
    } else if (name === "temperature") {
      fields[name] = value.trim() === "" || Number.isNaN(Number(value)) ? value : Number(value);
    } else {
      fields[name] = value;
    }
  }
  return fields;
}

/** A multipart transcription call as the seam's upload: the audio file and the text fields (arrays joined by commas under their `name[]`). */
async function transcriptionUpload(call: Call): Promise<TranscribeUpload> {
  const bytes = await readBytes(call.request, call.options.uploadBytes);
  const form = await new Response(bytes as ResponseBody, { headers: { "Content-Type": call.request.headers.get("content-type") ?? "" } })
    .formData()
    .catch(() => {
      throw new ApiError(WireErrorCode.InvalidParams, "the body is not valid multipart/form-data");
    });
  const parsed = parseWith<openrouter.TranscriptionForm>(openrouter.zTranscriptionForm, formFields(form));
  if (parsed.file === undefined) {
    throw new ApiError(WireErrorCode.InvalidParams, "file: the audio file is required (source_url is not supported)");
  }
  let provider: openrouter.STTRequest["provider"];
  if (parsed.provider !== undefined) {
    try {
      provider = openrouter.zSTTRequest.shape.provider.unwrap().parse(JSON.parse(parsed.provider)) as openrouter.STTRequest["provider"];
    } catch {
      throw new ApiError(WireErrorCode.InvalidParams, "provider: must be a JSON object of provider preferences");
    }
  }
  const fields: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (name === "model" || name === "file" || name === "provider" || value === undefined) {
      continue;
    }
    fields[name] = Array.isArray(value) ? value.join(",") : String(value);
  }
  const file = parsed.file as Blob & { readonly name?: string };
  return {
    kind: "multipart",
    model: parsed.model,
    ...(provider === undefined ? {} : { provider }),
    file: { bytes: new Uint8Array(await file.arrayBuffer()), contentType: file.type === "" ? "application/octet-stream" : file.type, filename: file.name ?? "audio" },
    fields,
  };
}

async function transcriptions(call: Call): Promise<Response> {
  const type = call.request.headers.get("content-type") ?? "";
  const request = /^multipart\/form-data\b/i.test(type.trim())
    ? await transcriptionUpload(call)
    : parseWith<openrouter.STTRequest>(openrouter.zSTTRequest, await jsonBody(call.request, call.options.jsonBytes));
  return emitGenerated(call, openrouter.zSTTResponse, await call.host.modelApi.transcribe(request, call.ctx), "transcription answer");
}

/** The kinds table as JSON: our own shape, not validated against an OpenRouter schema. */
async function capabilitiesOf(call: Call): Promise<Response> {
  return jsonOf(capabilities(), 200, call.ids);
}

async function modelEndpoints(call: Call): Promise<Response> {
  const answer = await call.host.modelApi.modelEndpoints(call.params["author"]!, call.params["slug"]!, call.ctx);
  return emit(call, openrouter.zModelEndpoints, answer, "endpoint list");
}

async function generation(call: Call): Promise<Response> {
  const id = generationId(call.query);
  call.ids.generationId = id;
  return emit(call, openrouter.zGeneration, await call.host.modelApi.generation(id, call.ctx), "generation record");
}

async function generationContent(call: Call): Promise<Response> {
  const id = generationId(call.query);
  call.ids.generationId = id;
  return emit(call, openrouter.zGenerationContent, await call.host.modelApi.generationContent(id, call.ctx), "generation content");
}

const HANDLERS: Readonly<Record<V1RouteId, (call: Call) => Promise<Response>>> = {
  [V1RouteId.Chat]: chat,
  [V1RouteId.Responses]: responses,
  [V1RouteId.Messages]: messages,
  [V1RouteId.Embeddings]: embeddings,
  [V1RouteId.EmbeddingsModels]: (call) => modelsOfKind(call, ModelApiKind.Embeddings),
  [V1RouteId.Rerank]: rerank,
  [V1RouteId.RerankModels]: (call) => modelsOfKind(call, ModelApiKind.Rerank),
  [V1RouteId.Extractions]: extractions,
  [V1RouteId.Images]: images,
  [V1RouteId.ImagesJobs]: imagesJobs,
  [V1RouteId.ImagesJob]: imagesJob,
  [V1RouteId.ImagesModels]: (call) => modelsOfKind(call, ModelApiKind.Image, openrouter.zImageModelsListResponse),
  [V1RouteId.Videos]: videos,
  [V1RouteId.Video]: video,
  [V1RouteId.VideoContent]: videoContent,
  [V1RouteId.VideosModels]: (call) => modelsOfKind(call, ModelApiKind.Video, openrouter.zVideoModelsListResponse),
  [V1RouteId.Speech]: speech,
  [V1RouteId.SpeechModels]: (call) => modelsOfKind(call, ModelApiKind.Speech, openrouter.zSpeechModelsListResponse),
  [V1RouteId.Transcriptions]: transcriptions,
  [V1RouteId.TranscriptionsModels]: (call) => modelsOfKind(call, ModelApiKind.Transcription, openrouter.zTranscriptionModelsListResponse),
  [V1RouteId.Capabilities]: capabilitiesOf,
  [V1RouteId.Systemone]: decisions,
  [V1RouteId.Decisions]: decisions,
  [V1RouteId.Models]: models,
  [V1RouteId.ModelEndpoints]: modelEndpoints,
  [V1RouteId.Generation]: generation,
  [V1RouteId.GenerationContent]: generationContent,
};

/** `models:call` stays the blanket scope; `ai:*` and the kind's `ai:<category>` also reach a kind route; a discovery route (no kind) takes any of them. */
function scopeRefusal(granted: readonly string[], kind: AiKindRow | null): V1Failure | null {
  const needed: readonly string[] = kind === null ? [Scope.ModelsCall, ...AI_SCOPES] : [Scope.ModelsCall, AI_SCOPE_ALL, kind.scope];
  if (needed.some((scope) => scopeAllows(granted, scope))) {
    return null;
  }
  const named = kind === null ? `${Scope.ModelsCall}, ${AI_SCOPE_ALL} or an ai:<category> scope` : `${Scope.ModelsCall}, ${AI_SCOPE_ALL} or ${kind.scope}`;
  return { status: 403, body: envelope(403, `this token lacks the scope ${named}`, ChatErrorType.PermissionDenied) };
}

/** Answer one request of the model API. Every response carries `X-Request-Id` and `X-Generation-Id`. */
export async function handleV1(request: Request, deps: V1Deps): Promise<Response> {
  const started = performance.now();
  const supplied = request.headers.get(HEADER_REQUEST_ID);
  const ids: Ids = { requestId: supplied !== null && REQUEST_ID.test(supplied) ? supplied : newId(), generationId: `${GENERATION_ID_PREFIX}${newId()}` };
  const cors = corsHeaders(request, deps.options);
  let route: string | null = null;
  let callerId: string | null = null;
  const finish = (response: Response): Response => {
    for (const [name, value] of Object.entries(cors)) {
      response.headers.set(name, value);
    }
    if (cors["Access-Control-Expose-Headers"] !== undefined) {
      response.headers.set("Access-Control-Expose-Headers", `${cors["Access-Control-Expose-Headers"]}, ${HEADER_GENERATION_ID}, ${HEADER_DROPPED_FIELDS}, Retry-After`);
    }
    const entry: RequestLog = { at: new Date().toISOString(), requestId: ids.requestId, method: route, status: response.status, ms: Math.round(performance.now() - started), callerId };
    deps.options.log?.(entry);
    return response;
  };
  try {
    const url = new URL(request.url);
    if (request.method === "OPTIONS" && Object.keys(cors).length > 0) {
      return finish(new Response(null, { status: 204, headers: headersOf(ids, "text/plain") }));
    }
    const found = matchV1(request.method, url.pathname);
    if (found === null) {
      return finish(failureOf({ status: 404, body: envelope(404, `no route ${request.method} ${url.pathname}`) }, ids));
    }
    if ("allowed" in found) {
      return finish(failureOf({ status: 405, body: envelope(405, `${request.method} is not allowed here`, undefined, { allowed: found.allowed }) }, ids, { Allow: found.allowed.join(", ") }));
    }
    const reserved = "reserved" in found ? found.reserved : null;
    if ("route" in found) {
      route = found.route.id;
    }
    if (deps.closing()) {
      return finish(failureOf({ status: 503, body: envelope(503, "the server is stopping") }, ids));
    }
    const caller: ApiCaller = await authenticate(deps.host, bearerToken(request.headers.get("authorization")), deps.peer(request));
    callerId = caller.caller.id;
    const refusal = scopeRefusal(caller.scopes, reserved ?? ("route" in found ? found.route.kind : null));
    if (refusal !== null) {
      return finish(failureOf(refusal, ids));
    }
    if (reserved !== null) {
      return finish(failureOf({ status: 501, body: envelope(501, `the kind ${reserved.id} is not implemented: ${reserved.blocker ?? "reserved"}`, undefined, { reason: AiErrorCode.KindNotImplemented, kind: reserved.id }) }, ids));
    }
    if (!("route" in found)) {
      return finish(failureOf({ status: 404, body: envelope(404, "no such route") }, ids));
    }
    const ctx: ModelApiContext = {
      caller: caller.caller,
      tenant: caller.tenant,
      tokenId: caller.tokenId ?? null,
      scopes: caller.scopes,
      limits: caller.limits ?? null,
      signal: request.signal,
    };
    const call: Call = {
      request,
      host: deps.host,
      ctx,
      params: found.params,
      query: url.searchParams,
      options: deps.options,
      ids,
      keepAliveMs: deps.v1?.keepAliveMs ?? DEFAULT_KEEP_ALIVE_MS,
      validate: deps.v1?.validateResponses ?? true,
    };
    return finish(await HANDLERS[found.route.id](call));
  } catch (error) {
    return finish(failureOf(v1Failure(error), ids));
  }
}
