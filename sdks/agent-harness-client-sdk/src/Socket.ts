import { ClosedReasonCode, PROTOCOL_MAX_VERSION, PROTOCOL_MIN_VERSION, WS_SUBPROTOCOL, ERROR_TABLE, WireErrorCode, WsCloseCode, AuthOk, AuthError, ServerFrame, SubscriptionResult, frameKind } from "@agent-harness/protocol/transport";
import type { ErrorBody, MethodDef } from "@agent-harness/protocol/transport";

import { AgentError, CLIENT_ERROR_CODES, toAgentError } from "./AgentError";
import { asGap, endsFeed, numericCursor } from "./Client";
import type { RawStream } from "./Client";
import { RUN_START, STABLE_MS, runStep } from "./RunPhase";
import type { RunEvent, RunOutcome, RunPhase } from "./RunPhase";
import type { CallOptions, RawNotification } from "./Types";


export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open" | "message" | "close" | "error", listener: (event: never) => void): void;
}

export type WebSocketConstructor = new (url: string, protocols?: string | string[]) => WebSocketLike;

export type ReconnectOptions = {
  readonly initialMs?: number;
  readonly maxMs?: number;
  readonly factor?: number;
  readonly jitter?: number;
  readonly maxAttempts?: number;
};

export type SocketOptions = {
  readonly url: string | (() => string);
  readonly token: () => Promise<string>;
  readonly WebSocket?: WebSocketConstructor;
  readonly clientInfo?: { readonly name: string; readonly version: string };
  readonly heartbeatMs?: number;
  readonly reconnect?: ReconnectOptions;
  readonly helloTimeoutMs?: number;
};

// Feature advertisement can grow independently; it is not consumed by this transport.
const HelloOk = AuthOk.omit({ features: true }).loose();
const OPEN = 1;
const DEFAULT_MAX_QUEUE = 1000;
const DEFAULT_CLIENT = { name: "@agent-harness/client-sdk", version: "0.1.0" } as const;

type Live = {
  readonly ws: WebSocketLike;
  lastSeen: number;
  serverHeartbeat?: number;
  heartbeat: ReturnType<typeof setInterval> | null;
};

type Connection =
  | { readonly kind: "idle" }
  | { readonly kind: "closed" }
  | { readonly kind: "opening"; readonly promise: Promise<Live>; readonly abort: AbortController }
  | { readonly kind: "ready"; readonly promise: Promise<Live>; readonly live: Live };

type Pending = {
  readonly cleanup: () => void;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: AgentError) => void;
  readonly onResult: ((result: { sub: string; cursor: string }) => void) | undefined;
};

type Outcome =
  | { readonly kind: "ended" }
  | { readonly kind: "stopped" }
  | { readonly kind: "lagged"; readonly cursor: string | undefined }
  | { readonly kind: "drop"; readonly error: AgentError }
  | { readonly kind: "fail"; readonly error: AgentError };

interface Listener {
  onNotification(cursor: string, event: unknown): void;
  onClosed(frame: { reason: string; cursor?: string; error?: ErrorBody }): void;
  onDrop(error: AgentError): void;
}

const RETRYABLE: ReadonlySet<string> = new Set([CLIENT_ERROR_CODES.network, CLIENT_ERROR_CODES.heartbeat]);

function isAuthorizationError(error: AgentError): boolean {
  const status = ERROR_TABLE[error.code]?.status ?? error.status;
  return status === 401 || status === 403 || error.code === ClosedReasonCode.AccessLost;
}

function closeError(code: number, reason: string): AgentError {
  if (code === WsCloseCode.Unauthenticated) {
    return new AgentError({ code: WireErrorCode.Unauthenticated, message: reason || "The server refused the token" });
  }
  if (code === WsCloseCode.NoCommonVersion) {
    return new AgentError({ code: WireErrorCode.ProtocolVersionUnsupported, message: reason || "No protocol version in common" });
  }
  return new AgentError({ code: CLIENT_ERROR_CODES.network, message: `The socket closed (${code})${reason === "" ? "" : `: ${reason}`}` });
}

function abortable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return work;
  return new Promise((resolve, reject) => {
    const aborted = (): void => reject(toAgentError(signal.reason ?? new DOMException("Aborted", "AbortError")));
    if (signal.aborted) aborted();
    else signal.addEventListener("abort", aborted, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}

export class SocketHub {
  private connection: Connection = { kind: "idle" };

  private get live(): Live | null {
    return this.connection.kind === "ready" ? this.connection.live : null;
  }
  private nextId = 1;
  private authority: string | null = null;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Map<string, Listener>();
  private readonly runs = new Set<Run>();

  constructor(readonly options: SocketOptions) {}

  subscribe(def: MethodDef, wire: Record<string, unknown>, options: CallOptions): RawStream {
    const run = new Run(this, def, wire, options);
    this.runs.add(run);
    run.start();
    return run;
  }

  release(run: Run): void {
    this.runs.delete(run);
    if (this.runs.size === 0) {
      this.shutdown(new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The socket was closed" }));
    }
  }

  async close(): Promise<void> {
    await Promise.all([...this.runs].map((run) => run.close()));
    this.shutdown(new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The client was closed" }));
    this.connection = { kind: "closed" };
  }

  connect(): Promise<Live> {
    if (this.connection.kind === "closed") return Promise.reject(new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The client was closed" }));
    if (this.connection.kind !== "idle") return this.connection.promise;
    const abort = new AbortController();
    const promise = this.open(abort.signal).then((live) => {
      if (this.connection.kind !== "opening" || this.connection.abort !== abort) {
        live.ws.close();
        throw new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The connection was cancelled" });
      }
      if (live.ws.readyState !== OPEN) throw new AgentError({ code: CLIENT_ERROR_CODES.network, message: "The socket closed during authentication" });
      this.connection = { kind: "ready", promise, live };
      this.startHeartbeat(live, live.serverHeartbeat);
      return live;
    }).catch((error: unknown) => {
      if (this.connection.kind === "opening" && this.connection.abort === abort) this.connection = { kind: "idle" };
      throw error;
    });
    this.connection = { kind: "opening", promise, abort };
    return promise;
  }

  async request(method: string, params: Record<string, unknown>, onResult?: (result: { sub: string; cursor: string }) => void, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The call was aborted" });
    const live = await abortable(this.connect(), signal);
    if (this.live !== live) {
      throw new AgentError({ code: CLIENT_ERROR_CODES.network, message: "The socket dropped" });
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const aborted = (): void => {
        this.pending.delete(id);
        cleanup();
        this.sendControl({ ctl: "cancel", id });
        reject(new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The call was aborted" }));
      };
      const timer = setTimeout(() => {
        this.pending.delete(id);
        cleanup();
        this.sendControl({ ctl: "cancel", id });
        reject(new AgentError({ code: CLIENT_ERROR_CODES.network, message: "The server did not answer the request" }));
      }, this.options.helloTimeoutMs ?? 10_000);
      const cleanup = (): void => { clearTimeout(timer); signal?.removeEventListener("abort", aborted); };
      if (signal?.aborted) { aborted(); return; }
      signal?.addEventListener("abort", aborted, { once: true });
      this.pending.set(id, { resolve, reject, onResult, cleanup });
      try {
        live.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        this.pending.delete(id);
        cleanup();
        reject(toAgentError(error));
      }
    });
  }

  listen(sub: string, listener: Listener): void {
    this.listeners.set(sub, listener);
  }

  unlisten(sub: string): void {
    this.listeners.delete(sub);
  }

  unsubscribe(sub: string): void {
    this.listeners.delete(sub);
    this.sendControl({ ctl: "unsubscribe", sub });
  }

  private sendControl(frame: object): void {
    if (this.live !== null && this.live.ws.readyState === OPEN) {
      try {
        this.live.ws.send(JSON.stringify(frame));
      } catch {
      }
    }
  }

  private async open(signal: AbortSignal): Promise<Live> {
    const Ctor = this.options.WebSocket ?? (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket;
    if (Ctor === undefined) {
      throw new AgentError({ code: CLIENT_ERROR_CODES.unsupported, message: "No WebSocket available: pass `WebSocket` to createClient" });
    }
    const token = await abortable(this.options.token(), signal);
    signal.throwIfAborted();
    const url = typeof this.options.url === "function" ? this.options.url() : this.options.url;
    return new Promise<Live>((resolve, reject) => {
      const ws = new Ctor(url, WS_SUBPROTOCOL);
      const live: Live = { ws, lastSeen: Date.now(), heartbeat: null };
      let phase: "waiting" | "authenticated" | "failed" = "waiting";
      const fail = (error: AgentError): void => {
        if (phase === "waiting") {
          phase = "failed";
          clearTimeout(helloTimer);
          signal.removeEventListener("abort", cancelled);
          reject(error);
          try {
            ws.close();
          } catch {
          }
        }
      };
      const helloTimer = setTimeout(() => fail(new AgentError({ code: CLIENT_ERROR_CODES.network, message: "The server did not answer auth.hello" })), this.options.helloTimeoutMs ?? 10_000);
      const cancelled = (): void => fail(toAgentError(signal.reason));
      signal.addEventListener("abort", cancelled, { once: true });
      if (signal.aborted) { cancelled(); return; }
      ws.addEventListener("open", () => {
        if (phase === "failed" || signal.aborted) return;
        try {
          ws.send(
            JSON.stringify({
              ctl: "auth.hello",
              token,
              protocol: { min: PROTOCOL_MIN_VERSION, max: PROTOCOL_MAX_VERSION },
              client: this.options.clientInfo ?? DEFAULT_CLIENT,
            }),
          );
        } catch (error) { fail(toAgentError(error)); }
      });
      ws.addEventListener("message", ((event: { data: unknown }) => {
        if (phase === "failed" || signal.aborted || (phase === "authenticated" && this.live !== live)) return;
        live.lastSeen = Date.now();
        let frame: Record<string, unknown>;
        try {
          const value = JSON.parse(String(event.data));
          const parsed = phase === "authenticated" ? ServerFrame.safeParse(value) : (value?.ctl === "auth.ok" ? HelloOk.safeParse(value) : AuthError.safeParse(value));
          if (!parsed.success) throw new Error("Invalid server frame");
          frame = parsed.data as Record<string, unknown>;
        } catch {
          const error = new AgentError({ code: CLIENT_ERROR_CODES.badResponse, message: "Invalid server frame" });
          if (phase === "authenticated") this.dropped(live, error);
          else fail(error);
          return;
        }
        if (phase !== "authenticated") {
          if (frame.ctl === "auth.ok") {
            if (frame.protocol !== PROTOCOL_MIN_VERSION) {
              fail(new AgentError({ code: WireErrorCode.ProtocolVersionUnsupported, message: "Unsupported server protocol" }));
              return;
            }
            const caller = frame.caller as { id: string; kind: string };
            const authority = JSON.stringify([frame.tenant, caller.kind, caller.id]);
            if (this.authority !== null && this.authority !== authority) {
              fail(new AgentError({ code: WireErrorCode.ForbiddenScope, message: "The authenticated identity changed; create a new client" }));
              return;
            }
            this.authority = authority;
            phase = "authenticated";
            clearTimeout(helloTimer);
            signal.removeEventListener("abort", cancelled);
            live.serverHeartbeat = (frame.limits as { heartbeat_seconds?: number } | undefined)?.heartbeat_seconds;
            resolve(live);
          } else if (frame.ctl === "auth.error") {
            fail(AgentError.fromBody(frame.error as ErrorBody));
          }
          return;
        }
        this.onFrame(frame);
      }) as (event: never) => void);
      ws.addEventListener("close", ((event: { code?: number; reason?: string }) => {
        const error = closeError(event.code ?? 1006, event.reason ?? "");
        if (phase === "authenticated") {
          this.dropped(live, error);
        } else {
          fail(error);
        }
      }) as (event: never) => void);
      ws.addEventListener("error", () => {
        if (phase !== "authenticated") fail(new AgentError({ code: CLIENT_ERROR_CODES.network, message: "The socket failed to open" }));
      });
    });
  }

  private startHeartbeat(live: Live, serverSeconds: number | undefined): void {
    const interval = this.options.heartbeatMs ?? (serverSeconds ?? 0) * 1000;
    if (interval <= 0) {
      return;
    }
    live.heartbeat = setInterval(() => {
      if (Date.now() - live.lastSeen > interval * 2) {
        this.dropped(live, new AgentError({ code: CLIENT_ERROR_CODES.heartbeat, message: "The server stopped answering" }));
        return;
      }
      this.sendControl({ ctl: "ping", t: Date.now() });
    }, interval);
  }

  private onFrame(frame: Record<string, unknown>): void {
    switch (frameKind(frame)) {
      case "response": {
        const entry = this.pending.get(frame.id as number);
        if (entry === undefined) {
          return;
        }
        this.pending.delete(frame.id as number);
        entry.cleanup();
        if ("error" in frame) {
          entry.reject(AgentError.fromBody(frame.error as ErrorBody));
        } else {
          if (entry.onResult !== undefined) {
            const parsed = SubscriptionResult.safeParse(frame.result);
            if (!parsed.success) {
              this.sendControl({ ctl: "cancel", id: frame.id });
              entry.reject(new AgentError({ code: CLIENT_ERROR_CODES.badResponse, message: "Invalid subscription response" }));
              return;
            }
            entry.onResult(parsed.data);
          }
          entry.resolve(frame.result);
        }
        return;
      }
      case "notification":
        this.listeners.get(frame.sub as string)?.onNotification(String(frame.cursor), frame.event);
        return;
      case "control":
        switch (frame.ctl) {
          case "ping":
            this.sendControl({ ctl: "pong", t: frame.t });
            return;
          case "closed":
            this.listeners.get(frame.sub as string)?.onClosed(frame as { reason: string; cursor?: string; error?: ErrorBody });
            return;
          default:
            return;
        }
      default:
        return;
    }
  }

  dropLive(): void {
    this.shutdown(new AgentError({ code: CLIENT_ERROR_CODES.network, message: "The endpoint changed", details: { reason: "endpoint_changed" } }));
  }

  private dropped(live: Live, error: AgentError): void {
    if (this.live !== live) {
      return;
    }
    this.connection = { kind: "idle" };
    if (live.heartbeat !== null) {
      clearInterval(live.heartbeat);
    }
    try {
      live.ws.close();
    } catch {
    }
    const pending = [...this.pending.values()];
    this.pending.clear();
    const listeners = [...this.listeners.values()];
    this.listeners.clear();
    for (const entry of pending) {
      entry.cleanup();
      entry.reject(error);
    }
    for (const listener of listeners) {
      listener.onDrop(error);
    }
  }

  private shutdown(error: AgentError): void {
    if (this.live !== null) {
      const live = this.live;
      this.dropped(live, error);
    }
    if (this.connection.kind === "opening") {
      const opening = this.connection;
      this.connection = { kind: "idle" };
      opening.abort.abort(error);
    }
  }
}

class Run implements RawStream, Listener {
  private readonly queue: RawNotification[] = [];
  private waiter: { resolve: (result: IteratorResult<RawNotification>) => void; reject: (error: AgentError) => void } | null = null;
  private failure: AgentError | null = null;
  private finished = false;
  private phase: RunPhase = RUN_START;
  private subscribedAt = 0;
  private received = 0;
  private sub: string | null = null;
  private lastCursor: string | null = null;
  private head: number | null = null;
  private subscribes = 0;
  private readonly maxQueue: number;
  private readonly onReconnected: CallOptions["onReconnected"];
  private wake: ((outcome: Outcome) => void) | null = null;
  private cancelSleep: (() => void) | null = null;
  private readonly resumable: boolean;
  private readonly stop = new AbortController();
  private detachAbort: () => void = () => {};

  constructor(
    private readonly hub: SocketHub,
    private readonly def: MethodDef,
    private readonly wire: Record<string, unknown>,
    options: CallOptions,
  ) {
    const signal = options.signal;
    this.onReconnected = options.onReconnected;
    this.maxQueue = options.maxQueue !== undefined && options.maxQueue >= 1 ? Math.floor(options.maxQueue) : DEFAULT_MAX_QUEUE;
    this.resumable = "after" in ((def.params as unknown as { shape?: Record<string, unknown> }).shape ?? {});
    const aborted = (): void => { void this.close(); };
    this.detachAbort = () => signal?.removeEventListener("abort", aborted);
    if (signal?.aborted === true) {
      this.advance({ kind: "stop" });
      this.finish(null);
    }
    if (!this.finished) signal?.addEventListener("abort", aborted, { once: true });
  }

  get cursor(): string | null {
    return this.lastCursor;
  }

  start(): void {
    void this.loop();
  }

  [Symbol.asyncIterator](): this {
    return this;
  }

  next(): Promise<IteratorResult<RawNotification>> {
    if (this.failure !== null && (this.queue.length === 0 || isAuthorizationError(this.failure))) {
      const error = this.failure;
      this.failure = null;
      return Promise.reject(error);
    }
    const item = this.queue.shift();
    if (item !== undefined) {
      return Promise.resolve({ done: false, value: item });
    }
    if (this.finished) {
      return Promise.resolve({ done: true, value: undefined });
    }
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
  }

  async return(): Promise<IteratorResult<RawNotification>> {
    await this.close();
    return { done: true, value: undefined };
  }

  async close(): Promise<void> {
    if (this.finished) {
      return;
    }
    this.advance({ kind: "stop" });
    this.queue.length = 0;
    this.cancelSleep?.();
    this.wake?.({ kind: "stopped" });
    if (this.sub !== null) {
      this.hub.unsubscribe(this.sub);
      this.sub = null;
    }
    this.finish(null);
  }

  onNotification(cursor: string, event: unknown): void {
    if (this.phase.kind === "ended" || this.finished) {
      return;
    }
    const gap = asGap(event);
    const seen = numericCursor(cursor);
    const last = numericCursor(this.lastCursor);
    if (gap === null && seen !== null && last !== null && seen <= last && !endsFeed(event)) {
      return;
    }
    const next = gap === null ? seen : numericCursor(String(gap.head));
    if (next !== null && next >= (last ?? 0)) {
      this.lastCursor = String(next);
    }
    this.received++;
    this.deliver({ cursor, event });
    if (endsFeed(event)) {
      this.wake?.({ kind: "ended" });
    }
  }

  onClosed(frame: { reason: string; cursor?: string; error?: ErrorBody }): void {
    switch (frame.reason) {
      case ClosedReasonCode.Lagged:
        this.wake?.({ kind: "lagged", cursor: frame.cursor });
        return;
      case ClosedReasonCode.AccessLost:
      case ClosedReasonCode.Error:
        this.queue.length = 0;
        this.wake?.({
          kind: "fail",
          error: frame.error === undefined ? new AgentError({ code: frame.reason, message: `The subscription ended: ${frame.reason}` }) : AgentError.fromBody(frame.error),
        });
        return;
      default:
        this.wake?.({ kind: "ended" });
    }
  }

  onDrop(error: AgentError): void {
    if (isAuthorizationError(error) || error.details?.reason === "endpoint_changed") this.queue.length = 0;
    this.sub = null;
    this.wake?.({ kind: "drop", error });
  }

  private deliver(item: RawNotification): void {
    if (this.waiter !== null) {
      const waiter = this.waiter;
      this.waiter = null;
      waiter.resolve({ done: false, value: item });
    } else if (this.queue.length >= this.maxQueue) {
      const dropped = this.queue[this.queue.length - 1]!;
      const floor = numericCursor(dropped.cursor) ?? numericCursor(this.lastCursor) ?? 0;
      const head = numericCursor(item.cursor) ?? numericCursor(this.lastCursor) ?? floor;
      this.queue.length = 0;
      this.queue.push({ cursor: item.cursor, event: { kind: "gap", floor, head } });
    } else {
      this.queue.push(item);
    }
  }

  private finish(error: AgentError | null): void {
    if (this.finished) {
      return;
    }
    if (error !== null && isAuthorizationError(error)) this.queue.length = 0;
    this.finished = true;
    this.detachAbort();
    this.stop.abort();
    this.failure = error;
    if (this.waiter !== null && this.queue.length === 0) {
      const waiter = this.waiter;
      this.waiter = null;
      this.failure = null;
      if (error === null) {
        waiter.resolve({ done: true, value: undefined });
      } else {
        waiter.reject(error);
      }
    }
  }

  private advance(event: RunEvent): void {
    const maxAttempts = this.hub.options.reconnect?.maxAttempts ?? 10;
    this.phase = runStep(this.phase, event, { maxAttempts, retryable: (error) => RETRYABLE.has(error.code) });
  }

  private useful(): boolean {
    return this.received > 0 || (this.subscribedAt > 0 && Date.now() - this.subscribedAt >= STABLE_MS);
  }

  private delay(attempt: number): number {
    const { initialMs = 250, maxMs = 10_000, factor = 2, jitter = 0.2 } = this.hub.options.reconnect ?? {};
    return Math.max(0, Math.min(maxMs, initialMs * factor ** (attempt - 1)) * (1 + jitter * (Math.random() * 2 - 1)));
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.cancelSleep = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  private async loop(): Promise<void> {
    try {
      while (this.phase.kind !== "ended") {
        let outcome: Outcome;
        this.received = 0;
        this.subscribedAt = 0;
        try {
          const params = { ...this.wire };
          const resume = this.lastCursor ?? (this.head === null ? null : String(this.head));
          if (this.resumable && resume !== null) {
            params.after = resume;
          } else if (params.after === "") {
            delete params.after;
          }
          const settled = new Promise<Outcome>((resolve) => {
            this.wake = resolve;
          });
          const answer: { head: number | null } = { head: null };
          await this.hub.request(this.def.method, params, (result) => {
            answer.head = numericCursor(result.cursor);
            if (this.finished) {
              this.hub.unsubscribe(result.sub);
              return;
            }
            this.sub = result.sub;
            this.hub.listen(result.sub, this);
          }, this.stop.signal);
          if (answer.head !== null && (this.head === null || answer.head > this.head)) {
            this.head = answer.head;
          }
          this.subscribedAt = Date.now();
          if (this.subscribes++ > 0 && !this.finished) {
            try {
              this.onReconnected?.({ head: answer.head });
            } catch {
            }
          }
          this.advance({ kind: "subscribed" });
          outcome = await settled;
        } catch (error) {
          outcome = { kind: "drop", error: toAgentError(error) };
        }
        this.wake = null;
        if (outcome.kind !== "ended" && outcome.kind !== "stopped" && this.sub !== null) {
          this.hub.unlisten(this.sub);
          this.sub = null;
        }
        if (outcome.kind === "lagged" && numericCursor(outcome.cursor ?? null) !== null && numericCursor(outcome.cursor ?? null)! >= (numericCursor(this.lastCursor) ?? 0)) {
          this.lastCursor = outcome.cursor!;
        }
        const step: RunOutcome = outcome.kind === "lagged" ? { kind: "lagged" } : outcome;
        this.advance({ kind: "outcome", outcome: step, useful: this.useful() });
        if (this.phase.kind === "backoff") {
          await this.sleep(this.delay(this.phase.attempt));
          this.advance({ kind: "slept" });
        }
      }
      if (this.sub !== null) {
        this.hub.unsubscribe(this.sub);
        this.sub = null;
      }
      const reason = this.phase.reason;
      this.finish(reason.kind === "failed" ? reason.error : null);
    } finally {
      this.hub.release(this);
    }
  }
}
