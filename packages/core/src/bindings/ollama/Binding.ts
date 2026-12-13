/**
 * `OllamaBinding`: text and embeddings from a local Ollama server, and discovery of its models.
 *
 * No capability table: `discover()` reads `/api/tags` and `/api/show`, so a model pulled tomorrow is addressable
 * tomorrow with no code change. Built from a provider's `connection`:
 * `{"base_url": ..., "connect_timeout": 5, "read_timeout": 300, "context_tokens": 16384}`. `context_tokens` is the window
 * Ollama is told to allocate on every call, and what discovery declares: Ollama runs a model at 4096 tokens when told
 * nothing, whatever the model supports. The long read timeout is for the cold load: the first call after idle took 25
 * seconds before its first token on the machine measured.
 *
 * `fetch` has no separate connect timeout, so `connectTimeout` is accepted for the provider's sake and the read timeout
 * is the one limit: the longest the server may be silent (before its headers, or between two chunks of a stream).
 */

import { systemClock } from "../../Clock";
import type { Clock } from "../../Clock";
import type { AiCallError } from "../../Errors";
import { BINDING_SHAPE_CHAT } from "../../Execution";
import type { ChatRoute, ChatStreamItem, EmbedRequest, IAiBinding } from "../../Execution";
import { isAiCallError } from "../../generation/Result";
import type { AiTurn } from "../../generation/Result";
import type { ChatRequest, ChatResult, IdSource, RequestContext } from "../../converters/Converter";
import type { AiProvider, AiProviderModel, IAiModelDiscovery } from "../../models/Catalogue";
import { streamWithRetry, withRetry } from "../Retry";
import { requestError, transportError } from "../Errors";
import { keySourceOf, readKey } from "../Credentials";
import type { ApiKeySource } from "../Credentials";

import { isUnknownEndpoint, readSystemone, SYSTEMONE_PATH, systemoneBody } from "../../converters/ollama/Systemone";
import type { DecisionsRequest, DecisionsResult } from "@agent-harness/openrouter";
import { createOllamaConverter } from "../../converters/ollama";
import type { OllamaConverter, OllamaModelFacts } from "../../converters/ollama";
import { chatPieces } from "../../converters/Boundary";
import * as wire from "./Chat";
import type { Wire } from "./Chat";
import { AiErrorCode } from "../../ErrorCodes";

export const DEFAULT_BASE_URL = "http://localhost:11434";

/** The global `fetch`, or a stand-in for tests. */
export type FetchFunction = (input: string, init?: RequestInit) => Promise<Response>;

export type OllamaOptions = {
  readonly baseUrl?: string;
  /** Seconds; see the module comment. */
  readonly connectTimeout?: number;
  /** Seconds. */
  readonly readTimeout?: number;
  readonly contextTokens?: number;
  readonly attempts?: number;
  readonly clock?: Clock;
  readonly fetch?: FetchFunction;
  /** The bearer credential of Ollama cloud, sent on decision calls; a local server needs none. */
  readonly apiKey?: ApiKeySource;
};

/** The ids a result minted here carry are never read back, so a counter is enough. */
function idSource(): IdSource {
  let next = 0;
  return {
    next: (prefix) => {
      const id = `${prefix}_${next}`;
      next += 1;
      return id;
    },
  };
}

/** What a request was stopped by, so a timeout reads as one and a caller's cancel reads as none. */
class Timeout extends Error {}

const UNREACHABLE = new Set(["ConnectionRefused", "ECONNREFUSED", "ENOTFOUND", "ECONNRESET", "EAI_AGAIN", "FailedToOpenSocket"]);

export class OllamaBinding implements IAiBinding, IAiModelDiscovery {
  readonly shape = BINDING_SHAPE_CHAT;
  private readonly baseUrl: string;
  private readonly readTimeout: number;
  private readonly attempts: number;
  private readonly contextTokens: number;
  private readonly clock: Clock;
  private readonly fetcher: FetchFunction;
  private readonly apiKey: ApiKeySource | undefined;
  /** What `/api/show` declared of each model discovery has seen: the converter reads tool, vision and thinking support from it. */
  private readonly facts = new Map<string, OllamaModelFacts>();
  private readonly converter: OllamaConverter;

  constructor(options: OllamaOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.readTimeout = (options.readTimeout ?? 300) * 1000;
    const attempts = options.attempts ?? 3;
    if (attempts < 1) {
      throw new Error(`attempts must be at least 1, not ${attempts}`);
    }
    this.attempts = attempts;
    this.contextTokens = options.contextTokens ?? wire.DEFAULT_CONTEXT_TOKENS;
    this.clock = options.clock ?? systemClock;
    this.fetcher = options.fetch ?? ((input, init) => fetch(input, init));
    this.apiKey = options.apiKey;
    this.converter = createOllamaConverter({ contextTokens: this.contextTokens, factsOf: (modelId) => this.facts.get(modelId) });
  }

  static fromProvider(provider: AiProvider, options: { readonly clock?: Clock } = {}): OllamaBinding {
    const connection = provider.connection;
    return new OllamaBinding({
      baseUrl: String(connection["base_url"] || DEFAULT_BASE_URL),
      connectTimeout: Number(connection["connect_timeout"] ?? 5),
      readTimeout: Number(connection["read_timeout"] ?? 300),
      attempts: Number(connection["attempts"] ?? 3),
      contextTokens: Number(connection["context_tokens"] ?? wire.DEFAULT_CONTEXT_TOKENS),
      ...(keySourceOf(provider.credentialRef) === undefined ? {} : { apiKey: keySourceOf(provider.credentialRef) as ApiKeySource }),
      ...(options.clock !== undefined ? { clock: options.clock } : {}),
    });
  }

  /** Nothing is held open between calls: each request owns its connection. */
  async close(): Promise<void> {
    // Kept so a host can close every binding it built the same way.
  }

  // ── generation ─────────────────────────────────────────────────────────────

  /** One non-streamed `/api/chat` call, answered as the chat shape. */
  async generate(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): Promise<ChatResult | AiCallError> {
    const body = this.chatBody(request, route, false);
    if (isAiCallError(body)) {
      return body;
    }
    return withRetry<ChatResult>(
      () =>
        this.post(
          "/api/chat",
          body,
          (answer) => {
            const converted = this.converter.fromProviderResponse(answer, { model: route.model, ids: idSource(), id: this.converter.id, created: 0 });
            return converted.ok ? converted.value : wire.callErrorOf(converted.error);
          },
          signal,
        ),
      { clock: this.clock, attempts: this.attempts },
    );
  }

  async *stream(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): AsyncGenerator<ChatStreamItem> {
    const body = this.chatBody(request, route, true);
    if (isAiCallError(body)) {
      yield body;
      return;
    }
    yield* streamWithRetry(() => this.streamOnce(body, route, signal), { clock: this.clock, attempts: this.attempts });
  }

  /** Embeddings are `/api/embed`, not a chat call. */
  async embed(request: EmbedRequest, signal?: AbortSignal): Promise<AiTurn | AiCallError> {
    const body = wire.embedRequest(request, { contextTokens: this.contextTokens });
    if (isAiCallError(body)) {
      return body;
    }
    const inputs = (body["input"] as unknown[]).length;
    return withRetry<AiTurn>(
      () => this.post("/api/embed", body, (body) => wire.generationFromEmbed(body, { inputs }), signal),
      { clock: this.clock, attempts: this.attempts },
    );
  }

  /**
   * A decision call: `POST {base_url}/v1/systemone`, on the local server and on Ollama cloud alike (the cloud adds a bearer
   * credential, the row's `credentialRef`). An endpoint the server does not have is `unsupported_kind`, so the cascade
   * escalates; a body that is not the schema is `malformed_response`, never a default answer.
   */
  async decide(request: DecisionsRequest, route: ChatRoute, signal?: AbortSignal): Promise<DecisionsResult | AiCallError> {
    const key = await readKey(this.apiKey, false, route.provider.id);
    if (isAiCallError(key)) {
      return key;
    }
    const body = JSON.stringify(systemoneBody(request));
    const headers = { "content-type": "application/json", ...(key === undefined ? {} : { authorization: `Bearer ${key}` }) };
    return withRetry<DecisionsResult>(
      async () => {
        const guard = this.guard(signal);
        try {
          guard.arm();
          const response = await this.fetcher(`${this.baseUrl}${SYSTEMONE_PATH}`, { method: "POST", headers, body, signal: guard.signal });
          const text = await response.text();
          if (response.status !== 200) {
            return isUnknownEndpoint(response.status, text)
              ? requestError(AiErrorCode.UnsupportedKind, `Ollama at ${this.baseUrl} has no ${SYSTEMONE_PATH} (status ${response.status})`)
              : wire.errorFromStatus(response.status, text, { modelId: request.model });
          }
          const read = readSystemone(text);
          return read.ok ? read.value : requestError(AiErrorCode.MalformedResponse, `Ollama's decision answer is not the expected shape: ${read.reason}`);
        } catch (error) {
          return this.httpError(error);
        } finally {
          guard.release();
        }
      },
      { clock: this.clock, attempts: this.attempts },
    );
  }

  /** The converter's `/api/chat` body for a chat request: a refusal is a request error. */
  private chatBody(request: ChatRequest, route: ChatRoute, stream: boolean): Wire | AiCallError {
    const context: RequestContext = { model: route.model, policy: { requireParameters: route.requireParameters }, media: new Map(), ids: idSource() };
    const converted = this.converter.toProviderRequest({ ...request, stream }, context);
    if (!converted.ok) {
      return wire.refused(converted.error);
    }
    route.onReport?.(converted.value.report);
    return converted.value.body;
  }

  private async *streamOnce(body: Wire, route: ChatRoute, outer?: AbortSignal): AsyncGenerator<ChatStreamItem> {
    let calls = 0;
    const translator = this.converter.fromProviderStream({
      model: route.model,
      ids: { next: (prefix) => `${prefix}_${(calls += 1) - 1}` },
      id: this.converter.id,
      created: 0,
    });
    const guard = this.guard(outer);
    try {
      const response = await this.fetcher(`${this.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: guard.signal,
      });
      if (response.status !== 200) {
        guard.arm();
        yield wire.errorFromStatus(response.status, await response.text(), { modelId: route.model.id });
        return;
      }
      if (response.body === null) {
        yield transportError(AiErrorCode.MalformedResponse, "Ollama's answer had no body");
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let pending = "";
      try {
        while (true) {
          guard.arm();
          const { done, value } = await reader.read();
          pending += decoder.decode(value, { stream: !done });
          const lines = pending.split("\n");
          pending = done ? "" : (lines.pop() ?? "");
          if (done && lines.length > 0 && lines[lines.length - 1] === "") {
            lines.pop();
          }
          for (const line of lines) {
            if (!line.trim()) {
              continue;
            }
            let frame: Wire;
            try {
              frame = JSON.parse(line) as Wire;
            } catch {
              yield transportError(AiErrorCode.MalformedFrame, `not a JSON frame: ${JSON.stringify(line.slice(0, 120))}`);
              return;
            }
            for (const item of chatPieces(translator.push(frame))) {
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
        // Closing the body is what tells Ollama to stop generating.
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
    // the connection ended before the final frame: the translator says so, an incomplete answer is never a quiet success
    for (const item of chatPieces(translator.end())) {
      if (isAiCallError(item)) {
        yield item;
        return;
      }
    }
  }

  private async post<T>(
    path: string,
    body: Wire,
    parse: (body: Wire) => T | AiCallError,
    outer?: AbortSignal,
  ): Promise<T | AiCallError> {
    const guard = this.guard(outer);
    try {
      guard.arm();
      const response = await this.fetcher(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: guard.signal,
      });
      const text = await response.text();
      if (response.status !== 200) {
        return wire.errorFromStatus(response.status, text, { modelId: String(body["model"]) });
      }
      try {
        return parse(JSON.parse(text) as Wire);
      } catch (error) {
        return transportError(AiErrorCode.MalformedResponse,
          `Ollama's answer did not parse: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } catch (error) {
      return this.httpError(error);
    } finally {
      guard.release();
    }
  }

  /** An abort signal that fires when the caller's does or when the server has been silent for the read timeout. */
  private guard(outer?: AbortSignal): { signal: AbortSignal; arm: () => void; release: () => void } {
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

  private httpError(error: unknown): AiCallError {
    const failure = error instanceof Error ? error : new Error(String(error));
    const code = (failure as { code?: unknown }).code;
    const cause = (failure as { cause?: { code?: unknown } }).cause;
    if (failure instanceof Timeout || failure.name === "TimeoutError" || (failure.name === "AbortError" && failure.cause instanceof Timeout)) {
      return transportError(AiErrorCode.Timeout, `Ollama at ${this.baseUrl} did not answer in time`);
    }
    if (
      (typeof code === "string" && UNREACHABLE.has(code)) ||
      (typeof cause?.code === "string" && UNREACHABLE.has(cause.code)) ||
      failure.message.includes("Unable to connect") ||
      failure.message === "fetch failed"
    ) {
      return transportError(AiErrorCode.Unreachable, `no Ollama at ${this.baseUrl}; start it with \`ollama serve\``);
    }
    return transportError(AiErrorCode.HttpError, `${failure.name}: ${failure.message}`);
  }

  // ── discovery ──────────────────────────────────────────────────────────────

  /**
   * Every model the server has pulled that completes or embeds. Throws when the server is down: a catalogue that cannot
   * list is not an empty catalogue, and the client says so. A model whose `/api/show` fails is skipped and logged, so
   * one broken pull does not hide the rest.
   */
  async discover(provider: AiProvider): Promise<AiProviderModel[]> {
    const guard = this.guard();
    let tags: Wire;
    try {
      guard.arm();
      const response = await this.fetcher(`${this.baseUrl}/api/tags`, { signal: guard.signal });
      if (!response.ok) {
        throw new Error(`Ollama /api/tags answered ${response.status}`);
      }
      tags = (await response.json()) as Wire;
    } finally {
      guard.release();
    }
    const models: AiProviderModel[] = [];
    const entries = Array.isArray(tags["models"]) ? (tags["models"] as Wire[]) : [];
    for (const entry of entries) {
      const name = (entry["name"] || entry["model"]) as string | undefined;
      if (!name) {
        continue;
      }
      let show: Wire;
      const showGuard = this.guard();
      try {
        showGuard.arm();
        const response = await this.fetcher(`${this.baseUrl}/api/show`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: name }),
          signal: showGuard.signal,
        });
        if (!response.ok) {
          throw new Error(`/api/show answered ${response.status}`);
        }
        show = (await response.json()) as Wire;
      } catch (error) {
        // Failed, timed out, unreadable.
        console.warn(`ollama: skipping ${name}, /api/show failed: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      } finally {
        showGuard.release();
      }
      this.facts.set(name, wire.factsFromShow(name, show));
      const model = wire.providerModelFromShow(provider.id, name, show, { contextTokens: this.contextTokens });
      if (model !== null) {
        models.push(model);
      }
    }
    return models;
  }
}

