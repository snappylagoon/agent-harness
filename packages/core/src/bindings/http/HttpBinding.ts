/**
 * `HttpChatBinding`: the transport every HTTP provider shares, around one `ProviderConverter`. It builds the request with the
 * converter, sends it with an injectable `fetch`, reads the answer (one JSON body, or a server-sent event stream through the
 * protocol's decoder), maps a failure through the converter's `errorMap`, and retries what the error says can be retried. Each
 * protocol (`openai`, `openrouter`, `anthropic`, `google`) is a spec of its URL, headers and decoder, and nothing else.
 *
 * Cancel is one rule: when the caller's signal aborts, or the stream is closed, the request is aborted in a `finally`. The read
 * timeout is the longest the server may be silent (before its headers, or between two chunks of a stream).
 */

import { systemClock } from "../../Clock";
import type { Clock } from "../../Clock";
import type { AiCallError } from "../../Errors";
import { AiErrorCode } from "../../ErrorCodes";
import { BINDING_SHAPE_CHAT } from "../../Execution";
import type { MediaBytes } from "../../MediaKinds";
import type { ChatRoute, ChatStreamItem, IAiBinding } from "../../Execution";
import { isAiCallError } from "../../generation/Result";
import { callErrorOfChat, chatPieces } from "../../converters/Boundary";
import { chatMediaUrls } from "../../converters/Converter";
import type { ChatRequest, ChatResult, IdSource, MediaResolver, ProviderConverter, RequestContext, ResolvedMedia, ResponseContext } from "../../converters/Converter";
import { readKey } from "../Credentials";
import type { ApiKeySource } from "../Credentials";
import { requestError, transportError } from "../Errors";
import { streamWithRetry, withRetry } from "../Retry";

/** The global `fetch`, or a stand-in for tests. */
export type FetchFunction = (input: string, init?: RequestInit) => Promise<Response>;

/** What every HTTP provider's failure looks like to its converter: the status, and the body parsed when it was JSON. */
export type HttpFailure = { readonly status: number; readonly body: unknown };

export type HttpBindingOptions = {
  readonly baseUrl: string;
  readonly apiKey?: ApiKeySource;
  /** Seconds; see the module comment. */
  readonly readTimeout?: number;
  readonly attempts?: number;
  readonly clock?: Clock;
  readonly fetch?: FetchFunction;
  /** Headers every request carries (OpenRouter's `X-Title`, a gateway's own). */
  readonly headers?: Readonly<Record<string, string>>;
  /** Fetches what a provider cannot take by url; absent: the converter sees no media. */
  readonly media?: MediaResolver;
};

/** What differs between protocols. */
export type HttpProtocolSpec<Req, Res, Ev> = {
  /** The provider's name in a message. */
  readonly name: string;
  readonly converter: ProviderConverter<Req, Res, Ev, HttpFailure>;
  /** Whether a call without a key is refused before any request. */
  readonly keyRequired: boolean;
  readonly url: (baseUrl: string, route: ChatRoute, stream: boolean) => string;
  /** The auth header of a key. */
  readonly authHeaders: (key: string) => Record<string, string>;
  /** SSE bytes to the provider's events (an event that is not JSON is the decoder's `error` event). */
  readonly decoder: () => { push(chunk: string | Uint8Array): Ev[]; end(): Ev[] };
};

/** What a generated response schema offers `postKind`: a strict parse that never throws. */
export type KindSchema<T> = { safeParse(value: unknown): { readonly success: true; readonly data: T } | { readonly success: false; readonly error: { readonly message: string } } };

export const DEFAULT_ATTEMPTS = 3;
export const DEFAULT_READ_TIMEOUT = 300;

/** What a request was stopped by, so a timeout reads as one and a caller's cancel reads as none. */
class Timeout extends Error {}

const UNREACHABLE = new Set(["ConnectionRefused", "ECONNREFUSED", "ENOTFOUND", "ECONNRESET", "EAI_AGAIN", "FailedToOpenSocket"]);

type Prepared = { readonly url: string; readonly body: string; readonly headers: Record<string, string> };

function idSource(): IdSource {
  let next = 0;
  return { next: (prefix) => `${prefix}_${(next += 1) - 1}` };
}

/** `https://host/v1/` as `https://host/v1`. */
export function trimBase(url: string): string {
  return url.replace(/\/+$/, "");
}

export class HttpChatBinding<Req, Res, Ev> implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;
  protected readonly baseUrl: string;
  protected readonly readTimeout: number;
  protected readonly attempts: number;
  protected readonly clock: Clock;
  protected readonly fetcher: FetchFunction;
  protected readonly apiKey: ApiKeySource | undefined;
  private readonly extraHeaders: Readonly<Record<string, string>>;
  private readonly media: MediaResolver | undefined;

  constructor(
    protected readonly spec: HttpProtocolSpec<Req, Res, Ev>,
    options: HttpBindingOptions,
  ) {
    this.baseUrl = trimBase(options.baseUrl);
    this.readTimeout = (options.readTimeout ?? DEFAULT_READ_TIMEOUT) * 1000;
    const attempts = options.attempts ?? DEFAULT_ATTEMPTS;
    if (attempts < 1) {
      throw new Error(`attempts must be at least 1, not ${attempts}`);
    }
    this.attempts = attempts;
    this.clock = options.clock ?? systemClock;
    this.fetcher = options.fetch ?? ((input, init) => fetch(input, init));
    this.apiKey = options.apiKey;
    this.extraHeaders = options.headers ?? {};
    this.media = options.media;
  }

  /** Nothing is held open between calls: each request owns its connection. */
  async close(): Promise<void> {
    // Kept so a host can close every binding it built the same way.
  }

  // -- generation ---------------------------------------------------------------------------------------------------

  async generate(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): Promise<ChatResult | AiCallError> {
    const prepared = await this.prepare(request, route, false);
    if (isAiCallError(prepared)) {
      return prepared;
    }
    return withRetry<ChatResult>(() => this.once(prepared, route, signal), { clock: this.clock, attempts: this.attempts });
  }

  async *stream(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): AsyncGenerator<ChatStreamItem> {
    const prepared = await this.prepare(request, route, true);
    if (isAiCallError(prepared)) {
      yield prepared;
      return;
    }
    yield* streamWithRetry(() => this.streamOnce(prepared, route, signal), { clock: this.clock, attempts: this.attempts });
  }

  // -- one request --------------------------------------------------------------------------------------------------

  /** The converter's body and the headers of the call; a refusal of the converter, or a missing key, is a request error. */
  private async prepare(request: ChatRequest, route: ChatRoute, stream: boolean): Promise<Prepared | AiCallError> {
    const key = await readKey(this.apiKey, this.spec.keyRequired, route.provider.id);
    if (isAiCallError(key)) {
      return key;
    }
    let media: ResolvedMedia = new Map();
    const urls = chatMediaUrls(request);
    if (this.media !== undefined && urls.length > 0) {
      media = await this.media.resolve(urls);
    }
    const context: RequestContext = { model: route.model, policy: { requireParameters: route.requireParameters }, media, ids: idSource() };
    const converted = this.spec.converter.toProviderRequest({ ...request, stream }, context);
    if (!converted.ok) {
      return requestError(converted.error.code ?? AiErrorCode.UnsupportedSetting, `${converted.error.field}: ${converted.error.message}`);
    }
    route.onReport?.(converted.value.report);
    return {
      url: this.spec.url(this.baseUrl, route, stream),
      body: JSON.stringify(converted.value.body),
      headers: {
        "content-type": "application/json",
        ...(stream ? { accept: "text/event-stream" } : {}),
        ...this.extraHeaders,
        ...(converted.value.headers ?? {}),
        ...(key === undefined ? {} : this.spec.authHeaders(key)),
      },
    };
  }

  private responseContext(route: ChatRoute): ResponseContext {
    return { model: route.model, ids: idSource(), id: this.spec.converter.id, created: 0 };
  }

  private async once(call: Prepared, route: ChatRoute, outer?: AbortSignal): Promise<ChatResult | AiCallError> {
    const guard = this.guard(outer);
    try {
      guard.arm();
      const response = await this.fetcher(call.url, { method: "POST", headers: call.headers, body: call.body, signal: guard.signal });
      const text = await response.text();
      if (response.status !== 200) {
        return this.failure(response.status, text);
      }
      let parsed: Res;
      try {
        parsed = JSON.parse(text) as Res;
      } catch (error) {
        return transportError(AiErrorCode.MalformedResponse, `${this.spec.name}'s answer did not parse: ${error instanceof Error ? error.message : String(error)}`);
      }
      const converted = this.spec.converter.fromProviderResponse(parsed, this.responseContext(route));
      return converted.ok ? converted.value : callErrorOfChat(converted.error);
    } catch (error) {
      return this.httpError(error);
    } finally {
      guard.release();
    }
  }

  private async *streamOnce(call: Prepared, route: ChatRoute, outer?: AbortSignal): AsyncGenerator<ChatStreamItem> {
    const translator = this.spec.converter.fromProviderStream(this.responseContext(route));
    const decoder = this.spec.decoder();
    const guard = this.guard(outer);
    try {
      guard.arm();
      const response = await this.fetcher(call.url, { method: "POST", headers: call.headers, body: call.body, signal: guard.signal });
      if (response.status !== 200) {
        yield this.failure(response.status, await response.text());
        return;
      }
      if (response.body === null) {
        yield transportError(AiErrorCode.MalformedResponse, `${this.spec.name}'s answer had no body`);
        return;
      }
      const reader = response.body.getReader();
      try {
        while (true) {
          guard.arm();
          const { done, value } = await reader.read();
          const events = done ? decoder.end() : decoder.push(value);
          for (const event of events) {
            for (const item of chatPieces(translator.push(event))) {
              yield item;
              if (isAiCallError(item)) {
                return;
              }
            }
          }
          if (done) {
            break;
          }
        }
      } finally {
        // Closing the body is what tells the provider to stop generating.
        await reader.cancel().catch(() => undefined);
      }
    } catch (error) {
      if (outer?.aborted) {
        return;
      }
      yield this.httpError(error);
      return;
    } finally {
      guard.release();
    }
    // the connection ended before the last event: the translator says so, an incomplete answer is never a quiet success
    for (const item of chatPieces(translator.end())) {
      yield item;
      if (isAiCallError(item)) {
        return;
      }
    }
  }

  // -- decision, rerank and extractions calls -------------------------------------------------------------------------

  /**
   * One JSON POST that is not a chat call (`/systemone`, `/rerank`, `/api/alpha/extractions`): the body as given, the answer
   * checked against `schema`. Any failure is an error value: a status through the converter's `errorMap`, an answer that is
   * not JSON or not the schema a `malformed_response` request error (not retried: the same body would come again), never a
   * default answer.
   */
  protected async postKind<T>(url: string, body: unknown, schema: KindSchema<T>, routeProvider: string, signal?: AbortSignal): Promise<T | AiCallError> {
    return this.exchange("POST", url, routeProvider, { contentType: "application/json", body: JSON.stringify(body) }, (response) => this.readKind(response, schema), signal);
  }

  /** One JSON GET (a job's state): the answer checked against `schema`, with the errors and retries of `postKind`. */
  protected async getKind<T>(url: string, schema: KindSchema<T>, routeProvider: string, signal?: AbortSignal): Promise<T | AiCallError> {
    return this.exchange("GET", url, routeProvider, {}, (response) => this.readKind(response, schema), signal);
  }

  /** One JSON POST whose answer is a file (spoken audio): the bytes whole, with the provider's content type. */
  protected async postBinary(url: string, body: unknown, routeProvider: string, signal?: AbortSignal): Promise<MediaBytes | AiCallError> {
    return this.exchange("POST", url, routeProvider, { contentType: "application/json", body: JSON.stringify(body) }, (response) => this.readBinary(response), signal);
  }

  /** One GET whose answer is a file (a finished video): the bytes whole, with the provider's content type. */
  protected async getBinary(url: string, routeProvider: string, signal?: AbortSignal): Promise<MediaBytes | AiCallError> {
    return this.exchange("GET", url, routeProvider, {}, (response) => this.readBinary(response), signal);
  }

  /** One multipart POST (an audio upload): no `content-type` is set, so `fetch` writes the boundary. */
  protected async postMultipart<T>(url: string, form: FormData, schema: KindSchema<T>, routeProvider: string, signal?: AbortSignal): Promise<T | AiCallError> {
    return this.exchange("POST", url, routeProvider, { body: form }, (response) => this.readKind(response, schema), signal);
  }

  /**
   * The request every kind call shares: the key, the headers, the guard and the retry. `read` turns a 200 answer into the value;
   * any other status goes through `failure` (the text of the body, so the error envelope maps as for chat).
   */
  private async exchange<T>(
    method: "GET" | "POST",
    url: string,
    routeProvider: string,
    request: { readonly contentType?: string; readonly body?: string | FormData },
    read: (response: Response) => Promise<T | AiCallError>,
    signal?: AbortSignal,
  ): Promise<T | AiCallError> {
    const key = await readKey(this.apiKey, this.spec.keyRequired, routeProvider);
    if (isAiCallError(key)) {
      return key;
    }
    const headers = {
      ...(request.contentType === undefined ? {} : { "content-type": request.contentType }),
      ...this.extraHeaders,
      ...(key === undefined ? {} : this.spec.authHeaders(key)),
    };
    return withRetry<T>(
      async () => {
        const guard = this.guard(signal);
        try {
          guard.arm();
          const response = await this.fetcher(url, { method, headers, ...(request.body === undefined ? {} : { body: request.body }), signal: guard.signal });
          if (response.status !== 200) {
            return this.failure(response.status, await response.text());
          }
          return await read(response);
        } catch (error) {
          return this.httpError(error);
        } finally {
          guard.release();
        }
      },
      { clock: this.clock, attempts: this.attempts },
    );
  }

  private async readKind<T>(response: Response, schema: KindSchema<T>): Promise<T | AiCallError> {
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      return requestError(AiErrorCode.MalformedResponse, `${this.spec.name}'s answer did not parse: ${error instanceof Error ? error.message : String(error)}`);
    }
    const checked = schema.safeParse(parsed);
    return checked.success
      ? checked.data
      : requestError(AiErrorCode.MalformedResponse, `${this.spec.name}'s answer is not the expected shape: ${checked.error.message.slice(0, 300)}`);
  }

  private async readBinary(response: Response): Promise<MediaBytes | AiCallError> {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { bytes, contentType: response.headers.get("content-type") ?? "application/octet-stream" };
  }

  // -- errors -------------------------------------------------------------------------------------------------------

  /** An HTTP failure through the converter: the status and `error_type` it says, retryable by its own rule. */
  private failure(status: number, text: string): AiCallError {
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // not JSON: the converter reads the text
    }
    return callErrorOfChat(this.spec.converter.errorMap({ status, body }));
  }

  private httpError(error: unknown): AiCallError {
    const failure = error instanceof Error ? error : new Error(String(error));
    const code = (failure as { code?: unknown }).code;
    const cause = (failure as { cause?: { code?: unknown } }).cause;
    if (failure instanceof Timeout || failure.name === "TimeoutError" || (failure.name === "AbortError" && failure.cause instanceof Timeout)) {
      return transportError(AiErrorCode.Timeout, `${this.spec.name} at ${this.baseUrl} did not answer in time`);
    }
    if (failure.name === "AbortError") {
      return requestError(AiErrorCode.Canceled, `the call to ${this.spec.name} was canceled`);
    }
    if (
      (typeof code === "string" && UNREACHABLE.has(code)) ||
      (typeof cause?.code === "string" && UNREACHABLE.has(cause.code)) ||
      failure.message.includes("Unable to connect") ||
      failure.message === "fetch failed"
    ) {
      return transportError(AiErrorCode.Unreachable, `no ${this.spec.name} at ${this.baseUrl}`);
    }
    return transportError(AiErrorCode.HttpError, `${failure.name}: ${failure.message}`);
  }

  /** An abort signal that fires when the caller's does or when the server has been silent for the read timeout. */
  protected guard(outer?: AbortSignal): { signal: AbortSignal; arm: () => void; release: () => void } {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const forward = (): void => controller.abort(outer?.reason);
    if (outer?.aborted) {
      forward();
    }
    outer?.addEventListener("abort", forward, { once: true });
    return {
      signal: controller.signal,
      arm: () => {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(new Timeout("read timeout")), this.readTimeout);
      },
      release: () => {
        clearTimeout(timer);
        outer?.removeEventListener("abort", forward);
        controller.abort();
      },
    };
  }

  // -- discovery helper ---------------------------------------------------------------------------------------------

  /** A GET of the provider's model list, parsed; throws when it fails (a catalogue that cannot list is not an empty one). */
  protected async getJson(url: string, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const key = await readKey(this.apiKey, this.spec.keyRequired, this.spec.name);
    if (isAiCallError(key)) {
      throw new Error(key.message);
    }
    const guard = this.guard(signal);
    try {
      guard.arm();
      const response = await this.fetcher(url, {
        headers: { ...this.extraHeaders, ...headers, ...(key === undefined ? {} : this.spec.authHeaders(key)) },
        signal: guard.signal,
      });
      if (!response.ok) {
        throw new Error(`${this.spec.name} ${new URL(url).pathname} answered ${response.status}`);
      }
      const body = (await response.json()) as unknown;
      return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    } finally {
      guard.release();
    }
  }
}
