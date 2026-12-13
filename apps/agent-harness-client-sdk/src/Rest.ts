import { HEADER_IDEMPOTENCY_KEY, HEADER_PROTOCOL_VERSION, HEADER_REQUEST_ID, PROTOCOL_VERSION, WS_PATH, ErrorEnvelope, routeParams } from "@agent-harness/protocol";
import type { MethodDef, RestRoute } from "@agent-harness/protocol";

import { AgentError, CLIENT_ERROR_CODES } from "./AgentError";
import { buildClient, makeDownload } from "./Client";
import { resolveEndpoint } from "./Endpoint";
import type { EndpointRef, ResolvedEndpoint } from "./Endpoint";
import type { RawStream, Transport } from "./Client";
import { SocketHub } from "./Socket";
import type { ReconnectOptions, WebSocketConstructor } from "./Socket";
import type { AgentClient, CallOptions, UploadBody, UploadOptions } from "./Types";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type ClientOptions = {
  /** The server's origin, such as `http://127.0.0.1:8787`; a path prefix is kept. Not needed when `endpoint` is given. */
  readonly baseUrl: string;
  /** The bearer token, or a function that returns the current one (called for every request and every socket connection). Not needed when `endpoint` is given. */
  readonly token: string | (() => string | Promise<string>);
  /**
   * A swappable endpoint: it takes precedence over `baseUrl` and `token`, is read for every request and every socket connection, and when
   * it changes the live socket is dropped so the subscriptions reconnect to the new one and resume with `after`.
   */
  readonly endpoint?: EndpointRef;
  /** The `fetch` to use (default: the global one). */
  readonly fetch?: FetchLike;
  /** The `WebSocket` to use (default: the global one). */
  readonly WebSocket?: WebSocketConstructor;
  /** Name and version sent in `auth.hello`. */
  readonly clientInfo?: { readonly name: string; readonly version: string };
  /** Milliseconds between pings; default is what the server says in `auth.ok` (`limits.heartbeat_seconds`). 0 turns the heartbeat off. */
  readonly heartbeatMs?: number;
  /** Backoff of the reconnect loop: `initialMs` 250, `factor` 2, `maxMs` 10000, `jitter` 0.2, `maxAttempts` unlimited. */
  readonly reconnect?: ReconnectOptions;
  /** How long to wait for `auth.ok` after the socket opens (default 10000). */
  readonly helloTimeoutMs?: number;
};

const PLACEHOLDER = /\{([a-z_]+)\}/g;

const singular = (key: string): string => (key.endsWith("s") ? key.slice(0, -1) : key);

/** The catalogue's query rule: scalars as they are, a list repeated (`tags=a&tags=b`), a map of strings as repeated `label=key:value`. */
function appendQuery(search: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined || value === null) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      search.append(key, String(item));
    }
  } else if (typeof value === "object") {
    for (const [name, entry] of Object.entries(value)) {
      search.append(singular(key), `${name}:${String(entry)}`);
    }
  } else {
    search.append(key, String(value));
  }
}

/** The binding to use: the route, or the alternative whose placeholders are all given. */
function pickRoute(def: MethodDef, wire: Record<string, unknown>): RestRoute {
  const rest = def.rest!;
  const candidates: readonly RestRoute[] = [rest, ...(rest.alt ?? [])];
  return candidates.find((route) => routeParams(route.route).every((name) => wire[name] !== undefined)) ?? rest;
}

const isAbort = (error: unknown, signal: AbortSignal | undefined): boolean => signal?.aborted === true || (error instanceof Error && error.name === "AbortError");

class RestTransport implements Transport {
  readonly kind = "rest" as const;
  private readonly fetchImpl: FetchLike;
  private readonly target: ResolvedEndpoint;
  private readonly hub: SocketHub;
  private readonly unsubscribe: () => void;

  constructor(options: ClientOptions | (Omit<ClientOptions, "baseUrl" | "token"> & { readonly endpoint: EndpointRef })) {
    const fetchImpl = options.fetch ?? globalThis.fetch?.bind(globalThis);
    this.fetchImpl = fetchImpl as FetchLike;
    this.target = resolveEndpoint(options);
    this.hub = new SocketHub({
      url: () => `${this.target.base().replace(/^http/, "ws")}${WS_PATH}`,
      token: () => this.tokenValue(),
      ...(options.WebSocket === undefined ? {} : { WebSocket: options.WebSocket }),
      ...(options.clientInfo === undefined ? {} : { clientInfo: options.clientInfo }),
      ...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
      ...(options.reconnect === undefined ? {} : { reconnect: options.reconnect }),
      ...(options.helloTimeoutMs === undefined ? {} : { helloTimeoutMs: options.helloTimeoutMs }),
    });
    // a moved endpoint: the live socket belongs to the old server; drop it (a retryable network close) so the subscriptions reconnect to the new one
    this.unsubscribe = this.target.ref.subscribe(() => this.hub.dropLive());
  }

  private tokenValue(): Promise<string> {
    return this.target.token();
  }

  /** Build and send the HTTP request of a method. */
  private async fetchMethod(def: MethodDef, wire: Record<string, unknown>, options: UploadOptions, body?: UploadBody): Promise<Response> {
    if (def.rest === undefined) {
      throw new AgentError({ code: CLIENT_ERROR_CODES.unsupported, message: `${def.method} has no REST route` });
    }
    if (this.fetchImpl === undefined) {
      throw new AgentError({ code: CLIENT_ERROR_CODES.unsupported, message: "No fetch available: pass `fetch` to createClient" });
    }
    const rest = def.rest;
    const route = pickRoute(def, wire);
    const remaining = { ...wire };
    const path = route.route.replace(PLACEHOLDER, (_match, name: string) => {
      const value = remaining[name];
      delete remaining[name];
      return encodeURIComponent(String(value));
    });
    const idempotencyKey = options.idempotencyKey ?? (typeof remaining.idempotency_key === "string" ? remaining.idempotency_key : undefined);
    delete remaining.idempotency_key;

    const raw = rest.body === "raw";
    const jsonBody = !raw && route.verb !== "GET" && route.verb !== "DELETE";
    const search = new URLSearchParams();
    const bodyParams: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(remaining)) {
      if (jsonBody && !(rest.query ?? []).includes(key)) {
        bodyParams[key] = value;
      } else {
        appendQuery(search, key, value);
      }
    }

    const headers: Record<string, string> = {
      ...options.headers,
      Authorization: `Bearer ${await this.tokenValue()}`,
      [HEADER_PROTOCOL_VERSION]: String(PROTOCOL_VERSION),
      Accept: rest.response === "binary" ? "*/*" : rest.response === "ndjson" ? "application/x-ndjson" : "application/json",
    };
    if (idempotencyKey !== undefined) {
      headers[HEADER_IDEMPOTENCY_KEY] = idempotencyKey;
    }
    if (options.range !== undefined) {
      headers.Range = options.range;
    }
    const init: RequestInit & { duplex?: "half" } = { method: route.verb, headers };
    if (options.signal !== undefined) {
      init.signal = options.signal;
    }
    if (raw) {
      headers["Content-Type"] = options.contentType ?? (body instanceof Blob && body.type !== "" ? body.type : "application/octet-stream");
      if (body !== undefined) {
        init.body = body as RequestInit["body"];
        if (body instanceof ReadableStream) {
          init.duplex = "half";
        }
      }
    } else if (jsonBody) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(bodyParams);
    }
    const query = search.toString();
    const url = `${this.target.base()}${path}${query === "" ? "" : `?${query}`}`;
    try {
      return await this.fetchImpl(url, init);
    } catch (error) {
      if (isAbort(error, options.signal)) {
        throw new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The call was aborted", cause: error });
      }
      throw new AgentError({ code: CLIENT_ERROR_CODES.network, message: error instanceof Error ? error.message : String(error), cause: error });
    }
  }

  /** The error of a non-2xx response: the envelope's, or `bad_response` with the status. */
  private async failure(response: Response): Promise<AgentError> {
    const requestId = response.headers.get(HEADER_REQUEST_ID);
    let parsed: unknown;
    try {
      parsed = JSON.parse(await response.text());
    } catch {
      parsed = undefined;
    }
    const envelope = ErrorEnvelope.safeParse(parsed);
    return envelope.success
      ? AgentError.fromBody(envelope.data.error, response.status, requestId)
      : new AgentError({ code: CLIENT_ERROR_CODES.badResponse, message: `HTTP ${response.status} without an error envelope`, status: response.status, requestId });
  }

  async request(def: MethodDef, wire: Record<string, unknown>, options: UploadOptions, body?: UploadBody): Promise<unknown> {
    // a method with no REST route (`terminals.input`, `terminals.ack`: typing and flow control) is a request frame on the shared socket
    if (def.rest === undefined && def.transport === "ws") {
      return this.hub.request(def.method, wire);
    }
    const response = await this.fetchMethod(def, wire, options, body);
    if (!response.ok) {
      throw await this.failure(response);
    }
    if (def.rest?.response === "binary") {
      const length = response.headers.get("Content-Length");
      return makeDownload({
        status: response.status,
        contentType: response.headers.get("Content-Type"),
        contentLength: length === null ? null : Number(length),
        contentRange: response.headers.get("Content-Range"),
        body: response.body ?? new Uint8Array(),
      });
    }
    const requestId = response.headers.get(HEADER_REQUEST_ID);
    let parsed: unknown;
    try {
      parsed = JSON.parse(await response.text());
    } catch (error) {
      if (isAbort(error, options.signal)) {
        throw new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The call was aborted", cause: error });
      }
      throw new AgentError({ code: CLIENT_ERROR_CODES.badResponse, message: "The answer is not JSON", status: response.status, requestId, cause: error });
    }
    const envelope = parsed as { ok?: unknown; data?: unknown };
    if (envelope?.ok !== true || !("data" in envelope)) {
      throw new AgentError({ code: CLIENT_ERROR_CODES.badResponse, message: "The answer is not the envelope", status: response.status, requestId });
    }
    return envelope.data;
  }

  async *lines(def: MethodDef, wire: Record<string, unknown>, options: CallOptions): AsyncIterable<unknown> {
    const response = await this.fetchMethod(def, wire, options);
    if (!response.ok) {
      throw await this.failure(response);
    }
    if (response.body === null) {
      return;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    const parse = (line: string): unknown => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new AgentError({ code: CLIENT_ERROR_CODES.badResponse, message: "A line of the answer is not JSON", status: response.status, cause: error });
      }
    };
    try {
      for (;;) {
        const chunk = await reader.read().catch((error: unknown) => {
          throw isAbort(error, options.signal)
            ? new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The call was aborted", cause: error })
            : new AgentError({ code: CLIENT_ERROR_CODES.network, message: String(error), cause: error });
        });
        pending += decoder.decode(chunk.value, { stream: !chunk.done });
        const parts = pending.split("\n");
        pending = chunk.done ? "" : parts.pop()!;
        for (const part of parts) {
          if (part.trim() !== "") {
            yield parse(part);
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

  subscribe(def: MethodDef, wire: Record<string, unknown>, options: CallOptions): RawStream {
    return this.hub.subscribe(def, wire, options);
  }

  close(): Promise<void> {
    this.unsubscribe();
    return this.hub.close();
  }
}

/**
 * The client over the network: REST through `fetch` for every method that has a route (JSON envelope, bearer token, protocol
 * version header, `Idempotency-Key`), and one shared WebSocket for the subscriptions, which reconnects and resumes. No call is
 * retried behind your back.
 */
export function createClient(options: ClientOptions | (Omit<ClientOptions, "baseUrl" | "token"> & { readonly endpoint: EndpointRef })): AgentClient {
  return buildClient(new RestTransport(options));
}
