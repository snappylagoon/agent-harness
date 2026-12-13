import { METHOD_LIST } from "@agent-harness/protocol";
import type { MethodDef } from "@agent-harness/protocol";
import type { WebSocketLike } from "@agent-harness/client-sdk/index";

// Stubs for the SDK tests: a `fetch` that records requests, a stub server that routes a request to a logical method through the
// registry (so REST and in-process calls can be compared), and a fake WebSocket whose server side the test scripts.

export type Seen = { url: URL; method: string; headers: Headers; body: string | Uint8Array | null; signal: AbortSignal | null };

export const envelope = (data: unknown, status = 200): Response => Response.json({ ok: true, data }, { status });
export const errorEnvelope = (status: number, code: string, message = code, details: Record<string, unknown> | null = null): Response =>
  Response.json({ ok: false, error: { code, message, details } }, { status, headers: { "X-Request-Id": "req-1" } });

/** A fetch that answers with `answer` and keeps what it was asked. */
export function stubFetch(answer: (seen: Seen) => Response | Promise<Response>): { fetch: (input: string, init?: RequestInit) => Promise<Response>; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    init.signal?.throwIfAborted();
    const body = init.body;
    const entry: Seen = {
      url: new URL(input),
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body: body === undefined || body === null ? null : typeof body === "string" ? body : body instanceof Uint8Array ? body : new Uint8Array(await new Response(body as ConstructorParameters<typeof Response>[0]).arrayBuffer()),
      signal: init.signal ?? null,
    };
    seen.push(entry);
    return answer(entry);
  };
  return { fetch, seen };
}

const routes = METHOD_LIST.flatMap((def) =>
  def.rest === undefined
    ? []
    : [def.rest, ...(def.rest.alt ?? [])].map((route) => ({
        def,
        verb: route.verb,
        names: [...route.route.matchAll(/\{([a-z_]+)\}/g)].map((match) => match[1]!),
        pattern: new RegExp(`^${route.route.replace(/\{[a-z_]+\}/g, "([^/]+)")}$`),
      })),
);

/** The logical method and the wire params of a request, read back through the registry's routes. */
export function routeOf(seen: Seen): { def: MethodDef; params: Record<string, unknown> } {
  for (const route of routes) {
    const match = route.pattern.exec(seen.url.pathname);
    if (route.verb === seen.method && match !== null) {
      const params: Record<string, unknown> = Object.fromEntries(route.names.map((name, index) => [name, decodeURIComponent(match[index + 1]!)]));
      for (const [key, value] of seen.url.searchParams) {
        params[key] = value;
      }
      if (typeof seen.body === "string" && seen.body !== "") {
        Object.assign(params, JSON.parse(seen.body));
      }
      return { def: route.def, params };
    }
  }
  throw new Error(`no route for ${seen.method} ${seen.url.pathname}`);
}

// ── a fake WebSocket ────────────────────────────────────────────────────────────

export type Frame = Record<string, unknown>;

/** The server side of one connection, handed to the test's script. */
export type ServerSocket = { readonly index: number; send(frame: Frame): void; drop(code?: number): void; readonly received: Frame[] };

/** A `WebSocket` constructor whose connections are answered by `onFrame`; `sockets` is every connection made, with its URL and protocols. */
export function fakeWebSocket(onFrame: (socket: ServerSocket, frame: Frame) => void): {
  WebSocket: new (url: string, protocols?: string | string[]) => WebSocketLike;
  sockets: { url: string; protocols: string | string[] | undefined; server: ServerSocket }[];
} {
  const sockets: { url: string; protocols: string | string[] | undefined; server: ServerSocket }[] = [];
  class FakeSocket implements WebSocketLike {
    readyState = 0;
    private readonly listeners = new Map<string, ((event: unknown) => void)[]>();
    constructor(url: string, protocols?: string | string[]) {
      const received: Frame[] = [];
      const server: ServerSocket = {
        index: sockets.length,
        received,
        send: (frame) => queueMicrotask(() => this.emit("message", { data: JSON.stringify(frame) })),
        drop: (code = 1006) => this.closeNow(code),
      };
      sockets.push({ url, protocols, server });
      this.onClientFrame = (frame) => {
        received.push(frame);
        onFrame(server, frame);
      };
      queueMicrotask(() => {
        this.readyState = 1;
        this.emit("open", {});
      });
    }
    private readonly onClientFrame: (frame: Frame) => void;
    addEventListener(type: string, listener: (event: never) => void): void {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener as (event: unknown) => void]);
    }
    send(data: string): void {
      if (this.readyState !== 1) {
        throw new Error("socket is not open");
      }
      this.onClientFrame(JSON.parse(data) as Frame);
    }
    close(code = 1000): void {
      this.closeNow(code);
    }
    private emit(type: string, event: unknown): void {
      for (const listener of this.listeners.get(type) ?? []) {
        listener(event);
      }
    }
    private closeNow(code: number): void {
      if (this.readyState !== 3) {
        this.readyState = 3;
        queueMicrotask(() => this.emit("close", { code, reason: "" }));
      }
    }
  }
  return { WebSocket: FakeSocket, sockets };
}

/** `auth.ok` for an `auth.hello`. */
export const authOk = (heartbeatSeconds = 0): Frame => ({
  ctl: "auth.ok",
  protocol: 1,
  caller: { id: "u1", name: null, kind: "user" },
  tenant: "t1",
  features: {},
  limits: { max_frame_bytes: 1048576, max_subscriptions: 50, heartbeat_seconds: heartbeatSeconds },
});

export const feedLine = (seq: number, kind = "model.delta"): Frame => ({ v: 1, c: "observe", e: { kind, seq, turnId: "t1" } });
export const feedEnd = (seq: number): Frame => ({ v: 1, c: "marker", e: { kind: "feed.end", state: "final_answer", seq } });

export const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
