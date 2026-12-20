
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

export type FetchFunction = (input: string, init?: RequestInit) => Promise<Response>;

export type HttpFailure = { readonly status: number; readonly body: unknown };

export type HttpBindingOptions = {
  readonly baseUrl: string;
  readonly apiKey?: ApiKeySource;
  readonly readTimeout?: number;
  readonly attempts?: number;
  readonly clock?: Clock;
  readonly fetch?: FetchFunction;
  readonly headers?: Readonly<Record<string, string>>;
  readonly media?: MediaResolver;
};

export type HttpProtocolSpec<Req, Res, Ev> = {
  readonly name: string;
  readonly converter: ProviderConverter<Req, Res, Ev, HttpFailure>;
  readonly keyRequired: boolean;
  readonly url: (baseUrl: string, route: ChatRoute, stream: boolean) => string;
  readonly authHeaders: (key: string) => Record<string, string>;
  readonly decoder: () => { push(chunk: string | Uint8Array): Ev[]; end(): Ev[] };
};

export type KindSchema<T> = { safeParse(value: unknown): { readonly success: true; readonly data: T } | { readonly success: false; readonly error: { readonly message: string } } };

export const DEFAULT_ATTEMPTS = 3;
export const DEFAULT_READ_TIMEOUT = 300;

class Timeout extends Error {}

const UNREACHABLE = new Set(["ConnectionRefused", "ECONNREFUSED", "ENOTFOUND", "ECONNRESET", "EAI_AGAIN", "FailedToOpenSocket"]);

type Prepared = { readonly url: string; readonly body: string; readonly headers: Record<string, string> };

function idSource(): IdSource {
  let next = 0;
  return { next: (prefix) => `${prefix}_${(next += 1) - 1}` };
}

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

  async close(): Promise<void> {
  }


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
    for (const item of chatPieces(translator.end())) {
      yield item;
      if (isAiCallError(item)) {
        return;
      }
    }
  }


  protected async postKind<T>(url: string, body: unknown, schema: KindSchema<T>, routeProvider: string, signal?: AbortSignal): Promise<T | AiCallError> {
    return this.exchange("POST", url, routeProvider, { contentType: "application/json", body: JSON.stringify(body) }, (response) => this.readKind(response, schema), signal);
  }

  protected async getKind<T>(url: string, schema: KindSchema<T>, routeProvider: string, signal?: AbortSignal): Promise<T | AiCallError> {
    return this.exchange("GET", url, routeProvider, {}, (response) => this.readKind(response, schema), signal);
  }

  protected async postBinary(url: string, body: unknown, routeProvider: string, signal?: AbortSignal): Promise<MediaBytes | AiCallError> {
    return this.exchange("POST", url, routeProvider, { contentType: "application/json", body: JSON.stringify(body) }, (response) => this.readBinary(response), signal);
  }

  protected async getBinary(url: string, routeProvider: string, signal?: AbortSignal): Promise<MediaBytes | AiCallError> {
    return this.exchange("GET", url, routeProvider, {}, (response) => this.readBinary(response), signal);
  }

  protected async postMultipart<T>(url: string, form: FormData, schema: KindSchema<T>, routeProvider: string, signal?: AbortSignal): Promise<T | AiCallError> {
    return this.exchange("POST", url, routeProvider, { body: form }, (response) => this.readKind(response, schema), signal);
  }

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


  private failure(status: number, text: string): AiCallError {
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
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


  protected async getJson(url: string, headers: Record<string, string> = {}): Promise<Record<string, unknown>> {
    const key = await readKey(this.apiKey, this.spec.keyRequired, this.spec.name);
    if (isAiCallError(key)) {
      throw new Error(key.message);
    }
    const guard = this.guard();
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
