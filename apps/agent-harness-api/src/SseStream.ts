import { newId } from "@agent-harness/core";
import { ClosedReasonCode, HEADER_REQUEST_ID, SSE_OPEN_COMMENT, SSE_PING_SECONDS, SSE_RETRY_MS, SseEventName, WireErrorCode, sseRoutes } from "@agent-harness/protocol";
import type { ErrorBody } from "@agent-harness/protocol";

import { authenticate, bearerToken, scopeAllows } from "./Auth";
import type { ApiCaller } from "./Auth";
import type { Subscription } from "./Dispatcher";
import { coerceQuery, paramNames } from "./Encode";
import { ApiError, describeError } from "./Errors";
import { REQUEST_ID, baseHeaders, compile, corsHeaders, errorResponse, jsonBody, jsonResponse } from "./Rest";
import type { RestDeps, Route } from "./Rest";
import type { StreamItem } from "./Streams";
import type { StreamTickets } from "./StreamTickets";
import { DEFAULT_WS_OPTIONS } from "./Ws";

// Server-Sent Events for every stream method of the catalogue (docs/API_SERVER.md, "Server-Sent Events"): one adaptor over
// `dispatch.subscribe`. A frame is `id: <cursor>`, `event: <kind or op, else message>` and `data: <the event, as the WebSocket sends it>`.
// The first frame is `retry:`, a comment (`: ping`) follows every silence, a gap is `event: gap`, and the last frame is `event: closed`
// with the reason of the WebSocket's `closed` control.

export type SseTimers = {
  readonly setInterval: (callback: () => void, ms: number) => unknown;
  readonly clearInterval: (handle: unknown) => void;
};

export type SseStreamOptions = {
  readonly pingSeconds: number;
  readonly retryMs: number;
  /** The reader may hold this many bytes unread ... */
  readonly highWaterBytes: number;
  /** ... for this many seconds before the stream closes with `lagged`. */
  readonly lagSeconds: number;
  /** How often `revalidate` runs. */
  readonly revalidateSeconds: number;
  readonly timers?: SseTimers;
};

export const DEFAULT_SSE_OPTIONS: SseStreamOptions = {
  pingSeconds: SSE_PING_SECONDS,
  retryMs: SSE_RETRY_MS,
  highWaterBytes: DEFAULT_WS_OPTIONS.highWaterBytes,
  lagSeconds: DEFAULT_WS_OPTIONS.lagSeconds,
  revalidateSeconds: DEFAULT_WS_OPTIONS.revalidateSeconds,
};

const REAL_TIMERS: SseTimers = {
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export type SseResponseInput = {
  readonly subscription: Subscription;
  /** Aborted when the stream ends for any reason: it is the `signal` the subscription was started with. */
  readonly abort: AbortController;
  readonly requestId: string;
  /** False when the token is no longer valid (checked every `revalidateSeconds`). Absent: never checked. */
  readonly revalidate?: () => Promise<boolean>;
  readonly options?: Partial<SseStreamOptions>;
  readonly headers?: Readonly<Record<string, string>>;
};

/** The name of the `event:` field of one item. */
export function sseEventName(event: unknown): string {
  const named = event as { kind?: unknown; op?: unknown } | null;
  return typeof named?.kind === "string" ? named.kind : typeof named?.op === "string" ? named.op : "message";
}

export const sseFrame = (event: string, data: unknown, cursor?: string): string =>
  `${cursor === undefined || cursor === "" ? "" : `id: ${cursor}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The response of a started subscription. A refusal before the first event is not here: it is an error response (`dispatch.subscribe` throws). */
export function sseResponse(input: SseResponseInput): Response {
  const options = { ...DEFAULT_SSE_OPTIONS, ...input.options };
  const timers = options.timers ?? REAL_TIMERS;
  const { events } = input.subscription;
  const encoder = new TextEncoder();
  const handles: unknown[] = [];
  let ended = false;
  let wrote = false;
  let cursor = input.subscription.cursor;
  let out!: ReadableStreamDefaultController<Uint8Array>;

  const write = (text: string): void => {
    if (!ended) {
      out.enqueue(encoder.encode(text));
      wrote = true;
    }
  };
  const stop = (): void => {
    for (const handle of handles.splice(0)) timers.clearInterval(handle);
    if (!ended) {
      ended = true;
      try {
        out.close();
      } catch {
        // the reader is gone
      }
    }
    input.abort.abort();
    void events.return(undefined).catch(() => undefined);
  };
  const closeWith = (reason: ClosedReasonCode, extra: { cursor?: string; error?: ErrorBody } = {}): void => {
    if (ended) return;
    write(sseFrame(SseEventName.Closed, { reason, ...extra }));
    stop();
  };
  /** Wait while the reader holds more than the high water mark; false when it stays behind too long or the stream ended. */
  const writable = async (): Promise<boolean> => {
    const since = Date.now();
    while ((out.desiredSize ?? 0) <= 0) {
      if (ended || Date.now() - since > options.lagSeconds * 1000) return false;
      await sleep(10);
    }
    return !ended;
  };

  async function pump(): Promise<void> {
    try {
      for (;;) {
        if (!(await writable())) {
          closeWith(ClosedReasonCode.Lagged, { cursor });
          return;
        }
        const next = await events.next();
        if (ended) return;
        if (next.done === true) return closeWith(ClosedReasonCode.Ended);
        const item: StreamItem = next.value;
        if (item.lagged === true) return closeWith(ClosedReasonCode.Lagged, { cursor: item.cursor });
        cursor = item.cursor === "" ? cursor : item.cursor;
        write(sseFrame(sseEventName(item.event), item.event, item.cursor));
        if (item.end === true) return closeWith(ClosedReasonCode.Ended);
      }
    } catch (error) {
      closeWith(ClosedReasonCode.Error, { error: describeError(error).error });
    }
  }

  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        out = controller;
        write(`retry: ${options.retryMs}\n\n${SSE_OPEN_COMMENT}`);
        wrote = false;
        if (options.pingSeconds > 0) {
          handles.push(
            timers.setInterval(() => {
              if (!wrote) write(": ping\n\n");
              wrote = false;
            }, options.pingSeconds * 1000),
          );
        }
        const { revalidate } = input;
        if (revalidate !== undefined && options.revalidateSeconds > 0) {
          handles.push(
            timers.setInterval(() => {
              void revalidate().then(
                (valid) => (valid ? undefined : closeWith(ClosedReasonCode.AccessLost)),
                () => closeWith(ClosedReasonCode.AccessLost),
              );
            }, options.revalidateSeconds * 1000),
          );
        }
        void pump();
      },
      cancel() {
        ended = true;
        stop();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: options.highWaterBytes }),
  );
  const headers = baseHeaders(input.requestId);
  headers.set("Content-Type", "text/event-stream; charset=utf-8");
  headers.set("X-Accel-Buffering", "no");
  for (const [name, value] of Object.entries(input.headers ?? {})) headers.set(name, value);
  return new Response(body, { status: 200, headers });
}

// ---- the routes -----------------------------------------------------------------------------------------------------------------

type SseRouteMatch = { readonly kind: "stream" | "ticket"; readonly route: Route };

const SSE_ROUTES: readonly SseRouteMatch[] = sseRoutes().flatMap(({ method, route, ticketRoute }) => [
  { kind: "stream" as const, route: compile(method, "GET", route) },
  { kind: "ticket" as const, route: compile(method, "POST", ticketRoute) },
]);

const matchSse = (path: string): { readonly found: SseRouteMatch; readonly path: Record<string, string> } | null => {
  for (const found of SSE_ROUTES) {
    const match = found.route.pattern.exec(path);
    if (match === null) continue;
    const values: Record<string, string> = {};
    for (const [index, name] of found.route.names.entries()) {
      try {
        values[name] = decodeURIComponent(match[index + 1]!);
      } catch {
        throw new ApiError(WireErrorCode.InvalidParams, `the path parameter ${name} is not valid`);
      }
    }
    return { found, path: values };
  }
  return null;
};

/** Whether a path is the SSE route of a stream method or its ticket route. */
export const isSsePath = (path: string): boolean => SSE_ROUTES.some(({ route }) => route.pattern.test(path));

export type SseDeps = RestDeps & { readonly tickets: StreamTickets; readonly sse?: Partial<SseStreamOptions> };

/** Answer a request for an SSE route or a ticket route; null when the path is none of them. */
export async function handleSse(request: Request, deps: SseDeps): Promise<Response | null> {
  const url = new URL(request.url);
  const supplied = request.headers.get(HEADER_REQUEST_ID);
  const requestId = supplied !== null && REQUEST_ID.test(supplied) ? supplied : newId();
  const cors = corsHeaders(request, deps.options);
  const started = performance.now();
  let logged: { method: string | null; callerId: string | null } = { method: null, callerId: null };
  const finish = (response: Response): Response => {
    for (const [name, value] of Object.entries(cors)) response.headers.set(name, value);
    deps.options.log?.({ at: new Date().toISOString(), requestId, method: logged.method, status: response.status, ms: Math.round(performance.now() - started), callerId: logged.callerId });
    return response;
  };
  try {
    const matched = matchSse(url.pathname);
    if (matched === null) return null;
    if (request.method === "OPTIONS" && Object.keys(cors).length > 0) {
      return finish(new Response(null, { status: 204, headers: baseHeaders(requestId) }));
    }
    const { kind, route } = matched.found;
    const { method } = route;
    logged = { method: method.method, callerId: null };
    if (request.method !== route.verb) {
      return finish(errorResponse(new ApiError(WireErrorCode.MethodNotAllowed, `${request.method} is not allowed here`, { allowed: [route.verb] }), requestId, { Allow: route.verb }));
    }
    if (deps.closing()) throw new ApiError(WireErrorCode.ShuttingDown, "the server is stopping");

    const abort = new AbortController();
    request.signal.addEventListener("abort", () => abort.abort(), { once: true });
    const peer = deps.peer(request);
    const names = paramNames(method.params);
    let caller: ApiCaller;
    let token: string;
    let params: Record<string, unknown>;
    const ticketText = kind === "stream" ? url.searchParams.get("ticket") : null;
    if (ticketText !== null) {
      // a ticket stands in for the Authorization header, once; the token it holds is checked again, never read from the URL
      const ticket = deps.tickets.consume(ticketText, method.method);
      if (ticket === null) throw new ApiError(WireErrorCode.Unauthenticated, "the ticket is unknown, used or expired");
      token = ticket.token;
      caller = await authenticate(deps.host, token, peer);
      const same = (a: readonly string[], b: readonly string[]): boolean => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
      if (!same(caller.scopes, ticket.caller.scopes) || Object.entries(matched.path).some(([name, value]) => ticket.params[name] !== value)) {
        throw new ApiError(WireErrorCode.Unauthenticated, "the ticket was issued for another token or other params");
      }
      params = { ...ticket.params, ...matched.path };
      const after = url.searchParams.get("after");
      if (after !== null) params["after"] = after;
    } else {
      const bearer = bearerToken(request.headers.get("authorization"));
      caller = await authenticate(deps.host, bearer, peer);
      token = bearer!;
      const body = kind === "ticket" ? await jsonBody(request, deps.options.jsonBytes) : {};
      params = { ...coerceQuery(method.params, url.searchParams, names), ...body, ...matched.path };
    }
    logged = { method: method.method, callerId: caller.caller.id };
    const lastEventId = request.headers.get("last-event-id");
    if (kind === "stream" && names.includes("after") && (params["after"] === undefined || params["after"] === "") && lastEventId !== null && lastEventId !== "") {
      params["after"] = lastEventId;
    }

    // a refusal (scope, params, a closed API) is an error response here, before any event
    const subscription = await deps.dispatch.subscribe({ method: method.method, params, caller, signal: abort.signal });
    if (kind === "ticket") {
      abort.abort();
      void subscription.events.return(undefined).catch(() => undefined);
      return finish(jsonResponse(deps.tickets.issue({ method: method.method, params, caller, token }), 200, requestId));
    }
    const revalidate = async (): Promise<boolean> => {
      const again = await authenticate(deps.host, token, peer);
      return scopeAllows(again.scopes, method.scope);
    };
    return finish(sseResponse({ subscription, abort, requestId, revalidate, ...(deps.sse === undefined ? {} : { options: deps.sse }) }));
  } catch (error) {
    return finish(errorResponse(error, requestId));
  }
}
