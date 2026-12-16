import { AI_PREFIX, HEADER_REQUEST_ID } from "@agent-harness/protocol";
import type {
  ChatRequest,
  ChatResult,
  ChatStreamChunk,
  DecisionsRequest,
  DecisionsResult,
  EmbeddingsRequest,
  EmbeddingsResult,
  ExtractionsRequest,
  ExtractionsResult,
  Generation,
  MessagesRequest,
  MessagesResult,
  MessagesStreamEvent,
  ModelEndpoints,
  ModelsList,
  RerankRequest,
  RerankResult,
  ResponsesRequest,
  ResponsesResult,
  StreamEvent,
  SystemoneRequest,
  SystemoneResult,
} from "@agent-harness/openrouter";

import { AgentError, CLIENT_ERROR_CODES } from "./AgentError";
import { AI_PATH, modelsPath } from "./AiPaths";
import { resolveEndpoint } from "./Endpoint";
import type { EndpointRef } from "./Endpoint";
import type { FetchLike } from "./Rest";

/** The header every model API answer carries: the id the generation record is read back by. */
export const HEADER_GENERATION_ID = "X-Generation-Id";

export type AiClientOptions = {
  /** The server's origin, such as `http://127.0.0.1:8787`; a path prefix is kept. Not needed when `endpoint` is given. */
  readonly baseUrl: string;
  /** The bearer token, or a function that returns the current one (called for every request). Not needed when `endpoint` is given. */
  readonly token: string | (() => string | Promise<string>);
  /** A swappable endpoint: it takes precedence over `baseUrl` and `token` and is read for every request. */
  readonly endpoint?: EndpointRef;
  /** The `fetch` to use (default: the global one). */
  readonly fetch?: FetchLike;
};

export type AiCallOptions = {
  readonly signal?: AbortSignal;
  readonly headers?: Readonly<Record<string, string>>;
};

/** What every call returns: the parsed body and the ids of the answer. `generationId` is the `X-Generation-Id` header (null when absent). */
export type AiResponse<T> = {
  readonly data: T;
  readonly generationId: string | null;
  readonly requestId: string | null;
};

/** A streamed answer: iterate it for the parsed chunks (the `[DONE]` frame ends it); the ids are known once it is returned. */
export type AiStream<T> = AsyncIterable<T> & {
  readonly generationId: string | null;
  readonly requestId: string | null;
};

/** Bytes of an answer (speech, video content) with their media type. */
export type AiBytes = { readonly bytes: Uint8Array; readonly contentType: string | null };

// The kinds that OpenRouter defines and the generated package has no schema for: loose shapes with the fields every one has.
export type ImagesRequest = { readonly model: string; readonly prompt: string; readonly [field: string]: unknown };
export type VideosRequest = { readonly model: string; readonly prompt: string; readonly [field: string]: unknown };
export type SpeechRequest = { readonly model: string; readonly input: string; readonly voice?: string; readonly [field: string]: unknown };
export type TranscriptionRequest = { readonly model: string; readonly [field: string]: unknown };
/** An upload: the audio goes as a multipart `file` part; every other field is a text part (arrays as `name[]`, objects as JSON). */
export type TranscriptionUpload = {
  readonly model: string;
  readonly file: Blob | Uint8Array | ArrayBuffer;
  /** The file name of the part (default `audio`). */
  readonly filename?: string;
  /** The media type of the bytes (a Blob keeps its own when this is absent). */
  readonly contentType?: string;
  readonly [field: string]: unknown;
};
export type TranscriptionResult = { readonly text?: string; readonly [field: string]: unknown };
export type ImagesResult = { readonly data?: readonly Record<string, unknown>[]; readonly [field: string]: unknown };
/** A job (image or video): `status` tells when to stop polling. */
export type AiJob = { readonly id: string; readonly status?: string; readonly [field: string]: unknown };
export type AiCapability = {
  readonly id: string;
  readonly category: string;
  readonly paths: readonly string[];
  readonly scope: string;
  readonly implemented: boolean;
  readonly stream: boolean;
  readonly async: boolean;
  readonly backends: readonly string[];
  readonly blocker: string | null;
};
export type AiCapabilities = { readonly kinds: readonly AiCapability[] };

export type ModelsListQuery = { readonly outputModalities?: string | readonly string[] };

export type WaitOptions = AiCallOptions & {
  /** Milliseconds between two polls (default 2000). */
  readonly intervalMs?: number;
  /** Give up after this long with `poll_timeout` (default 600000). */
  readonly timeoutMs?: number;
};

/** The statuses after which a job does not change any more. */
export const TERMINAL_JOB_STATUSES: readonly string[] = ["completed", "succeeded", "failed", "cancelled", "canceled", "expired", "error"];

export type AiClient = {
  readonly chat: {
    readonly completions: {
      create(request: ChatRequest, options?: AiCallOptions): Promise<AiResponse<ChatResult>>;
      stream(request: ChatRequest, options?: AiCallOptions): Promise<AiStream<ChatStreamChunk>>;
    };
  };
  readonly responses: {
    create(request: ResponsesRequest, options?: AiCallOptions): Promise<AiResponse<ResponsesResult>>;
    stream(request: ResponsesRequest, options?: AiCallOptions): Promise<AiStream<StreamEvent>>;
  };
  readonly messages: {
    create(request: MessagesRequest, options?: AiCallOptions): Promise<AiResponse<MessagesResult>>;
    stream(request: MessagesRequest, options?: AiCallOptions): Promise<AiStream<MessagesStreamEvent>>;
  };
  readonly embeddings: {
    create(request: EmbeddingsRequest, options?: AiCallOptions): Promise<AiResponse<EmbeddingsResult>>;
    models(options?: AiCallOptions): Promise<AiResponse<ModelsList>>;
  };
  readonly rerank: {
    create(request: RerankRequest, options?: AiCallOptions): Promise<AiResponse<RerankResult>>;
    models(options?: AiCallOptions): Promise<AiResponse<ModelsList>>;
  };
  readonly decisions: { create(request: DecisionsRequest, options?: AiCallOptions): Promise<AiResponse<DecisionsResult>> };
  readonly systemone: { create(request: SystemoneRequest, options?: AiCallOptions): Promise<AiResponse<SystemoneResult>> };
  readonly extractions: { create(request: ExtractionsRequest, options?: AiCallOptions): Promise<AiResponse<ExtractionsResult>> };
  readonly images: {
    create(request: ImagesRequest, options?: AiCallOptions): Promise<AiResponse<ImagesResult>>;
    models(options?: AiCallOptions): Promise<AiResponse<ModelsList>>;
    readonly jobs: {
      create(request: ImagesRequest, options?: AiCallOptions): Promise<AiResponse<AiJob>>;
      get(id: string, options?: AiCallOptions): Promise<AiResponse<AiJob>>;
      /** Poll until the job is terminal (completed, failed, ...); the caller reads `status`. */
      wait(id: string, options?: WaitOptions): Promise<AiResponse<AiJob>>;
    };
  };
  readonly videos: {
    create(request: VideosRequest, options?: AiCallOptions): Promise<AiResponse<AiJob>>;
    get(id: string, options?: AiCallOptions): Promise<AiResponse<AiJob>>;
    wait(id: string, options?: WaitOptions): Promise<AiResponse<AiJob>>;
    content(id: string, options?: AiCallOptions): Promise<AiResponse<AiBytes>>;
    models(options?: AiCallOptions): Promise<AiResponse<ModelsList>>;
  };
  readonly speech: {
    create(request: SpeechRequest, options?: AiCallOptions): Promise<AiResponse<AiBytes>>;
    models(options?: AiCallOptions): Promise<AiResponse<ModelsList>>;
  };
  readonly transcriptions: {
    create(request: TranscriptionRequest | TranscriptionUpload, options?: AiCallOptions): Promise<AiResponse<TranscriptionResult>>;
    models(options?: AiCallOptions): Promise<AiResponse<ModelsList>>;
  };
  readonly models: {
    list(query?: ModelsListQuery, options?: AiCallOptions): Promise<AiResponse<ModelsList>>;
    endpoints(author: string, slug: string, options?: AiCallOptions): Promise<AiResponse<ModelEndpoints>>;
  };
  readonly capabilities: { get(options?: AiCallOptions): Promise<AiResponse<AiCapabilities>> };
  readonly generation: {
    get(id: string, options?: AiCallOptions): Promise<AiResponse<Generation>>;
    content(id: string, options?: AiCallOptions): Promise<AiResponse<unknown>>;
  };
};

const isAbort = (error: unknown, signal: AbortSignal | undefined): boolean => signal?.aborted === true || (error instanceof Error && error.name === "AbortError");
const abortedError = (cause: unknown): AgentError => new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The call was aborted", cause });

/** The OpenRouter envelope `{ error: { code, message, metadata? } }` as an AgentError: the code is `metadata.reason` (such as `kind_not_implemented`), else `metadata.error_type`, else the status. */
function failureOf(parsed: unknown, status: number, requestId: string | null): AgentError {
  const error = typeof parsed === "object" && parsed !== null ? (parsed as { error?: unknown }).error : undefined;
  if (typeof error !== "object" || error === null || typeof (error as { message?: unknown }).message !== "string") {
    return new AgentError({ code: CLIENT_ERROR_CODES.badResponse, message: `HTTP ${status} without an error envelope`, status, requestId });
  }
  const body = error as { code?: unknown; message: string; metadata?: unknown };
  const metadata = typeof body.metadata === "object" && body.metadata !== null ? (body.metadata as Record<string, unknown>) : null;
  const named = [metadata?.reason, metadata?.error_type].find((value): value is string => typeof value === "string");
  return new AgentError({ code: named ?? String(body.code ?? status), message: body.message, status, details: metadata, requestId });
}

/** The parsed `data:` frames of a Server-Sent Events body; `[DONE]` ends it. */
async function* frames(response: Response, signal: AbortSignal | undefined): AsyncIterable<unknown> {
  if (response.body === null) {
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  const parse = (block: string): { done: boolean; value?: unknown } => {
    const data = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (data === "") {
      return { done: false };
    }
    if (data === "[DONE]") {
      return { done: true };
    }
    try {
      return { done: false, value: JSON.parse(data) };
    } catch (error) {
      throw new AgentError({ code: CLIENT_ERROR_CODES.badResponse, message: "A frame of the stream is not JSON", status: response.status, cause: error });
    }
  };
  try {
    for (;;) {
      const chunk = await reader.read().catch((error: unknown) => {
        throw isAbort(error, signal) ? abortedError(error) : new AgentError({ code: CLIENT_ERROR_CODES.network, message: String(error), cause: error });
      });
      pending += decoder.decode(chunk.value, { stream: !chunk.done }).replace(/\r\n/g, "\n");
      const blocks = pending.split("\n\n");
      pending = chunk.done ? "" : blocks.pop()!;
      for (const block of blocks) {
        const frame = parse(block);
        if (frame.done) {
          return;
        }
        if ("value" in frame) {
          yield frame.value;
        }
      }
      if (chunk.done) {
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

const UPLOAD_PART_KEYS = new Set(["file", "filename", "contentType"]);

const isUpload = (request: TranscriptionRequest | TranscriptionUpload): request is TranscriptionUpload => "file" in request;

/** The multipart form of an upload: `file` with its name, then every other field as text (the shape the server's form reader expects). */
function uploadForm(upload: TranscriptionUpload): FormData {
  const form = new FormData();
  const { file, filename, contentType } = upload;
  const options: BlobPropertyBag = contentType === undefined ? {} : { type: contentType };
  const blob = file instanceof Blob && contentType === undefined ? file : new Blob([file as ArrayBuffer], options);
  form.append("file", blob, filename ?? "audio");
  for (const [key, value] of Object.entries(upload)) {
    if (UPLOAD_PART_KEYS.has(key) || value === undefined || value === null) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        form.append(`${key}[]`, String(item));
      }
    } else {
      form.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
    }
  }
  return form;
}

const sleep = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(abortedError(signal.reason));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortedError(signal?.reason));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/**
 * The client of the model API (`/api/v1/ai`): typed methods over the OpenRouter-shaped routes, with the same options, bearer token and
 * request id as `createClient`. A call returns `{ data, generationId, requestId }`; a non-2xx answer throws an `AgentError` built from the
 * error envelope (a reserved kind answers `kind_not_implemented`). No call is retried behind your back.
 */
export function createAiClient(options: AiClientOptions | (Omit<AiClientOptions, "baseUrl" | "token"> & { readonly endpoint: EndpointRef })): AiClient {
  const fetchImpl = options.fetch ?? globalThis.fetch?.bind(globalThis);
  const target = resolveEndpoint(options);

  async function send(verb: "GET" | "POST", path: string, body: unknown, call: AiCallOptions | undefined, accept: string): Promise<Response> {
    if (fetchImpl === undefined) {
      throw new AgentError({ code: CLIENT_ERROR_CODES.unsupported, message: "No fetch available: pass `fetch` to createAiClient" });
    }
    const token = await target.token();
    const headers: Record<string, string> = { ...call?.headers, Authorization: `Bearer ${token}`, Accept: accept };
    const init: RequestInit = { method: verb, headers };
    if (call?.signal !== undefined) {
      init.signal = call.signal;
    }
    if (body instanceof FormData) {
      init.body = body; // fetch adds the multipart Content-Type with its boundary
    } else if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let response: Response;
    try {
      response = await fetchImpl(`${target.base()}${AI_PREFIX}/${path}`, init);
    } catch (error) {
      throw isAbort(error, call?.signal) ? abortedError(error) : new AgentError({ code: CLIENT_ERROR_CODES.network, message: error instanceof Error ? error.message : String(error), cause: error });
    }
    if (!response.ok) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await response.text());
      } catch {
        parsed = undefined;
      }
      throw failureOf(parsed, response.status, response.headers.get(HEADER_REQUEST_ID));
    }
    return response;
  }

  const ids = (response: Response): { generationId: string | null; requestId: string | null } => ({
    generationId: response.headers.get(HEADER_GENERATION_ID),
    requestId: response.headers.get(HEADER_REQUEST_ID),
  });

  async function json<T>(verb: "GET" | "POST", path: string, body: unknown, call?: AiCallOptions): Promise<AiResponse<T>> {
    const response = await send(verb, path, body, call, "application/json");
    let data: T;
    try {
      data = JSON.parse(await response.text()) as T;
    } catch (error) {
      if (isAbort(error, call?.signal)) {
        throw abortedError(error);
      }
      throw new AgentError({ code: CLIENT_ERROR_CODES.badResponse, message: "The answer is not JSON", status: response.status, requestId: response.headers.get(HEADER_REQUEST_ID), cause: error });
    }
    return { data, ...ids(response) };
  }

  async function bytes(verb: "GET" | "POST", path: string, body: unknown, call?: AiCallOptions): Promise<AiResponse<AiBytes>> {
    const response = await send(verb, path, body, call, "*/*");
    let content: Uint8Array;
    try {
      content = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      throw isAbort(error, call?.signal) ? abortedError(error) : new AgentError({ code: CLIENT_ERROR_CODES.network, message: String(error), cause: error });
    }
    return { data: { bytes: content, contentType: response.headers.get("Content-Type") }, ...ids(response) };
  }

  async function stream<T>(path: string, request: object, call?: AiCallOptions): Promise<AiStream<T>> {
    const response = await send("POST", path, { ...request, stream: true }, call, "text/event-stream");
    return { ...ids(response), [Symbol.asyncIterator]: () => (frames(response, call?.signal) as AsyncIterable<T>)[Symbol.asyncIterator]() };
  }

  const post = <T>(path: string) => (request: object, call?: AiCallOptions): Promise<AiResponse<T>> => json<T>("POST", path, request, call);
  const list = (path: string) => (call?: AiCallOptions): Promise<AiResponse<ModelsList>> => json<ModelsList>("GET", modelsPath(path), undefined, call);
  const byId = (path: string, id: string): string => `${path}/${encodeURIComponent(id)}`;

  async function wait(path: string, id: string, call: WaitOptions | undefined): Promise<AiResponse<AiJob>> {
    const intervalMs = call?.intervalMs ?? 2000;
    const deadline = Date.now() + (call?.timeoutMs ?? 600_000);
    for (;;) {
      const polled = await json<AiJob>("GET", byId(path, id), undefined, call);
      if (polled.data.status !== undefined && TERMINAL_JOB_STATUSES.includes(polled.data.status)) {
        return polled;
      }
      if (Date.now() + intervalMs > deadline) {
        throw new AgentError({ code: CLIENT_ERROR_CODES.pollTimeout, message: `The job ${id} was not terminal in time (last status: ${polled.data.status ?? "unknown"})` });
      }
      await sleep(intervalMs, call?.signal);
    }
  }

  return {
    chat: { completions: { create: post<ChatResult>(AI_PATH.chat), stream: (request, call) => stream<ChatStreamChunk>(AI_PATH.chat, request, call) } },
    responses: { create: post<ResponsesResult>(AI_PATH.responses), stream: (request, call) => stream<StreamEvent>(AI_PATH.responses, request, call) },
    messages: { create: post<MessagesResult>(AI_PATH.messages), stream: (request, call) => stream<MessagesStreamEvent>(AI_PATH.messages, request, call) },
    embeddings: { create: post<EmbeddingsResult>(AI_PATH.embedding), models: list(AI_PATH.embedding) },
    rerank: { create: post<RerankResult>(AI_PATH.rerank), models: list(AI_PATH.rerank) },
    decisions: { create: post<DecisionsResult>(AI_PATH.decision) },
    systemone: { create: post<SystemoneResult>(AI_PATH.systemone) },
    extractions: { create: post<ExtractionsResult>(AI_PATH.extraction) },
    images: {
      create: post<ImagesResult>(AI_PATH.image),
      models: list(AI_PATH.image),
      jobs: {
        create: post<AiJob>(AI_PATH.imageJobs),
        get: (id, call) => json<AiJob>("GET", byId(AI_PATH.imageJobs, id), undefined, call),
        wait: (id, call) => wait(AI_PATH.imageJobs, id, call),
      },
    },
    videos: {
      create: post<AiJob>(AI_PATH.video),
      get: (id, call) => json<AiJob>("GET", byId(AI_PATH.video, id), undefined, call),
      wait: (id, call) => wait(AI_PATH.video, id, call),
      content: (id, call) => bytes("GET", `${byId(AI_PATH.video, id)}/content`, undefined, call),
      models: list(AI_PATH.video),
    },
    speech: { create: (request, call) => bytes("POST", AI_PATH.speech, request, call), models: list(AI_PATH.speech) },
    transcriptions: {
      create: (request, call) => json<TranscriptionResult>("POST", AI_PATH.transcription, isUpload(request) ? uploadForm(request) : request, call),
      models: list(AI_PATH.transcription),
    },
    models: {
      list: (query, call) => {
        const modalities = query?.outputModalities;
        const text = modalities === undefined ? "" : typeof modalities === "string" ? modalities : modalities.join(",");
        return json<ModelsList>("GET", text === "" ? AI_PATH.models : `${AI_PATH.models}?${new URLSearchParams({ output_modalities: text })}`, undefined, call);
      },
      endpoints: (author, slug, call) => json<ModelEndpoints>("GET", `${AI_PATH.models}/${encodeURIComponent(author)}/${encodeURIComponent(slug)}/endpoints`, undefined, call),
    },
    capabilities: { get: (call) => json<AiCapabilities>("GET", AI_PATH.capabilities, undefined, call) },
    generation: {
      get: (id, call) => json<Generation>("GET", `${AI_PATH.generation}?${new URLSearchParams({ id })}`, undefined, call),
      content: (id, call) => json<unknown>("GET", `${AI_PATH.generation}/content?${new URLSearchParams({ id })}`, undefined, call),
    },
  };
}
