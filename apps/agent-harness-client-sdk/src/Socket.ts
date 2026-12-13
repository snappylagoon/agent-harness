import { ClosedReasonCode, PROTOCOL_MAX_VERSION, PROTOCOL_MIN_VERSION, WS_SUBPROTOCOL, WireErrorCode, WsCloseCode, frameKind } from "@agent-harness/protocol";
import type { ErrorBody, MethodDef } from "@agent-harness/protocol";

import { AgentError, CLIENT_ERROR_CODES, toAgentError } from "./AgentError";
import { asGap, endsFeed, numericCursor } from "./Client";
import type { RawStream } from "./Client";
import { RUN_START, STABLE_MS, runStep } from "./RunPhase";
import type { RunEvent, RunOutcome, RunPhase } from "./RunPhase";
import type { CallOptions, RawNotification } from "./Types";

// One WebSocket per client, shared by every subscription. It opens when the first subscription starts and closes when the last
// one ends. A dropped socket (close, error or a silent peer) reconnects with backoff and every live subscription is made again
// with `after` set to the last cursor it delivered (before any event: the head the subscribe answered); a notification at or below
// that cursor is dropped, so a resume has no gap and no duplicate, but a gap marker is always delivered. Only a positive integer
// cursor moves the resume point. The queue of a slow consumer is bounded: past `maxQueue` the backlog becomes one gap item. The token travels in `auth.hello`, never in the URL.

/** The part of the WebSocket API the client uses (the browser's, Bun's and `ws`' all fit). */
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
  /** 0 to 1: the delay varies by this fraction either way. */
  readonly jitter?: number;
  /** Failed attempts in a row before the stream fails with `network_error` (default 10). */
  readonly maxAttempts?: number;
};

export type SocketOptions = {
  /** The WebSocket URL, or a function read on every connection attempt (so an endpoint can move). */
  readonly url: string | (() => string);
  readonly token: () => Promise<string>;
  readonly WebSocket?: WebSocketConstructor;
  readonly clientInfo?: { readonly name: string; readonly version: string };
  readonly heartbeatMs?: number;
  readonly reconnect?: ReconnectOptions;
  readonly helloTimeoutMs?: number;
};

const OPEN = 1;
const DEFAULT_MAX_QUEUE = 1000;
const DEFAULT_CLIENT = { name: "@agent-harness/client-sdk", version: "0.1.0" } as const;

type Live = {
  readonly ws: WebSocketLike;
  lastSeen: number;
  heartbeat: ReturnType<typeof setInterval> | null;
};

type Pending = {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: AgentError) => void;
  /** Runs inside the message handler, before anything after the response is handled. */
  readonly onResult: ((result: { sub: string; cursor: string }) => void) | undefined;
};

type Outcome =
  | { readonly kind: "ended" }
  | { readonly kind: "stopped" }
  | { readonly kind: "lagged"; readonly cursor: string | undefined }
  | { readonly kind: "drop"; readonly error: AgentError }
  | { readonly kind: "fail"; readonly error: AgentError };

/** The subscription's side of the socket. */
interface Listener {
  onNotification(cursor: string, event: unknown): void;
  onClosed(frame: { reason: string; cursor?: string; error?: ErrorBody }): void;
  onDrop(error: AgentError): void;
}

const RETRYABLE: ReadonlySet<string> = new Set([CLIENT_ERROR_CODES.network, CLIENT_ERROR_CODES.heartbeat]);

function closeError(code: number, reason: string): AgentError {
  if (code === WsCloseCode.Unauthenticated) {
    return new AgentError({ code: WireErrorCode.Unauthenticated, message: reason || "The server refused the token" });
  }
  if (code === WsCloseCode.NoCommonVersion) {
    return new AgentError({ code: WireErrorCode.ProtocolVersionUnsupported, message: reason || "No protocol version in common" });
  }
  return new AgentError({ code: CLIENT_ERROR_CODES.network, message: `The socket closed (${code})${reason === "" ? "" : `: ${reason}`}` });
}

export class SocketHub {
  private connecting: Promise<Live> | null = null;
  private live: Live | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Map<string, Listener>();
  private readonly runs = new Set<Run>();

  constructor(readonly options: SocketOptions) {}

  /** Start a subscription: it connects, subscribes, and follows the cursor across drops. */
  subscribe(def: MethodDef, wire: Record<string, unknown>, options: CallOptions): RawStream {
    const run = new Run(this, def, wire, options);
    this.runs.add(run);
    run.start();
    return run;
  }

  /** A run is over: close the socket when it was the last. */
  release(run: Run): void {
    this.runs.delete(run);
    if (this.runs.size === 0) {
      this.shutdown(new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The socket was closed" }));
    }
  }

  async close(): Promise<void> {
    await Promise.all([...this.runs].map((run) => run.close()));
    this.shutdown(new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The client was closed" }));
  }

  connect(): Promise<Live> {
    this.connecting ??= this.open().catch((error: unknown) => {
      this.connecting = null;
      throw error;
    });
    return this.connecting;
  }

  /** Send a request frame and wait for its response. */
  async request(method: string, params: Record<string, unknown>, onResult?: (result: { sub: string; cursor: string }) => void): Promise<unknown> {
    const live = await this.connect();
    if (this.live !== live) {
      throw new AgentError({ code: CLIENT_ERROR_CODES.network, message: "The socket dropped" });
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onResult });
      try {
        live.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        this.pending.delete(id);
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

  /** Best effort: tell the server and forget the subscription. */
  unsubscribe(sub: string): void {
    this.listeners.delete(sub);
    this.sendControl({ ctl: "unsubscribe", sub });
  }

  private sendControl(frame: object): void {
    if (this.live !== null && this.live.ws.readyState === OPEN) {
      try {
        this.live.ws.send(JSON.stringify(frame));
      } catch {
        // the socket is going away; the close handler does the rest
      }
    }
  }

  private async open(): Promise<Live> {
    const Ctor = this.options.WebSocket ?? (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket;
    if (Ctor === undefined) {
      throw new AgentError({ code: CLIENT_ERROR_CODES.unsupported, message: "No WebSocket available: pass `WebSocket` to createClient" });
    }
    const token = await this.options.token();
    const url = typeof this.options.url === "function" ? this.options.url() : this.options.url;
    return new Promise<Live>((resolve, reject) => {
      const ws = new Ctor(url, WS_SUBPROTOCOL);
      const live: Live = { ws, lastSeen: Date.now(), heartbeat: null };
      let authenticated = false;
      let failed = false;
      const fail = (error: AgentError): void => {
        if (!authenticated && !failed) {
          failed = true;
          clearTimeout(helloTimer);
          reject(error);
          try {
            ws.close();
          } catch {
            // already closed
          }
        }
      };
      const helloTimer = setTimeout(() => fail(new AgentError({ code: CLIENT_ERROR_CODES.network, message: "The server did not answer auth.hello" })), this.options.helloTimeoutMs ?? 10_000);
      ws.addEventListener("open", () => {
        ws.send(
          JSON.stringify({
            ctl: "auth.hello",
            token,
            protocol: { min: PROTOCOL_MIN_VERSION, max: PROTOCOL_MAX_VERSION },
            client: this.options.clientInfo ?? DEFAULT_CLIENT,
          }),
        );
      });
      ws.addEventListener("message", ((event: { data: unknown }) => {
        live.lastSeen = Date.now();
        let frame: Record<string, unknown>;
        try {
          frame = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        if (!authenticated) {
          if (frame.ctl === "auth.ok") {
            authenticated = true;
            clearTimeout(helloTimer);
            this.live = live;
            this.startHeartbeat(live, (frame.limits as { heartbeat_seconds?: number } | undefined)?.heartbeat_seconds);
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
        if (authenticated) {
          this.dropped(live, error);
        } else {
          fail(error);
        }
      }) as (event: never) => void);
      ws.addEventListener("error", () => {
        // a close event follows; it carries the reason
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
        if ("error" in frame) {
          entry.reject(AgentError.fromBody(frame.error as ErrorBody));
        } else {
          entry.onResult?.(frame.result as { sub: string; cursor: string });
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

  /** The endpoint moved: drop the live socket with a retryable network error so every subscription reconnects (and resumes) at once. */
  dropLive(): void {
    if (this.live !== null) {
      this.dropped(this.live, new AgentError({ code: CLIENT_ERROR_CODES.network, message: "The endpoint changed" }));
    }
  }

  /** The connection is gone: fail what waits on it and tell every subscription. */
  private dropped(live: Live, error: AgentError): void {
    if (this.live !== live) {
      return;
    }
    this.live = null;
    this.connecting = null;
    if (live.heartbeat !== null) {
      clearInterval(live.heartbeat);
    }
    try {
      live.ws.close();
    } catch {
      // already closed
    }
    const pending = [...this.pending.values()];
    this.pending.clear();
    const listeners = [...this.listeners.values()];
    this.listeners.clear();
    for (const entry of pending) {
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
    this.connecting = null;
  }
}

/** One subscription: the consumer's iterator and the loop that keeps it connected. */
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
  /** The head the last subscribe answered: where a resume starts when no event came yet. */
  private head: number | null = null;
  private subscribes = 0;
  private readonly maxQueue: number;
  private readonly onReconnected: CallOptions["onReconnected"];
  private wake: ((outcome: Outcome) => void) | null = null;
  private cancelSleep: (() => void) | null = null;
  private readonly resumable: boolean;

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
    if (signal?.aborted === true) {
      this.advance({ kind: "stop" });
      this.finish(null);
    }
    signal?.addEventListener("abort", () => void this.close(), { once: true });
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
    const item = this.queue.shift();
    if (item !== undefined) {
      return Promise.resolve({ done: false, value: item });
    }
    if (this.failure !== null) {
      const error = this.failure;
      this.failure = null;
      return Promise.reject(error);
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
    // a repeat is dropped, except a gap (it says what was lost) and the end of a feed (it has the cursor of the last event, and is how a client learns the feed is over)
    if (gap === null && seen !== null && last !== null && seen <= last && !endsFeed(event)) {
      return;
    }
    // only a positive integer moves the resume point, a gap moves it to its head, and it never goes back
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
    this.sub = null;
    this.wake?.({ kind: "drop", error });
  }

  private deliver(item: RawNotification): void {
    if (this.waiter !== null) {
      const waiter = this.waiter;
      this.waiter = null;
      waiter.resolve({ done: false, value: item });
    } else if (this.queue.length >= this.maxQueue) {
      // a consumer too slow: the backlog goes, one gap says so, and the stream goes on from the newest
      const dropped = this.queue[this.queue.length - 1]!;
      const floor = numericCursor(dropped.cursor) ?? numericCursor(this.lastCursor) ?? 0;
      const head = numericCursor(item.cursor) ?? numericCursor(this.lastCursor) ?? floor;
      this.queue.length = 0;
      this.queue.push({ cursor: item.cursor, event: { kind: "gap", floor, head } });
    } else {
      this.queue.push(item);
    }
  }

  /** The producer is done: the consumer drains the queue, then sees the end or the error. */
  private finish(error: AgentError | null): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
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

  /** A connection proves useful by delivering an event or staying subscribed for STABLE_MS; only then does the retry counter reset. */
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
          // never an empty `after`; a resume starts after the last event, or else after the head the subscribe answered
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
              // closed while the subscribe was on its way: tell the server at once
              this.hub.unsubscribe(result.sub);
              return;
            }
            this.sub = result.sub;
            this.hub.listen(result.sub, this);
          });
          if (answer.head !== null && (this.head === null || answer.head > this.head)) {
            this.head = answer.head;
          }
          this.subscribedAt = Date.now();
          if (this.subscribes++ > 0 && !this.finished) {
            try {
              this.onReconnected?.({ head: answer.head });
            } catch {
              // the app's callback must not break the stream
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
        // an old server closes a slow subscription with `lagged`: resume from the cursor it names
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
