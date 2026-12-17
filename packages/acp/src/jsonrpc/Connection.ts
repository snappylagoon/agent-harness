import { AcpErrorCode, AcpProtocolNotification } from "../Methods.ts";
import { NdjsonFramer } from "./Framer.ts";
import {
  FrameErrorKind,
  JsonRpcErrorCode,
  isJsonRpcNotification,
  isJsonRpcRequest,
  serializeMessage,
  type FrameError,
  type FrameEvent,
  type JsonRpcErrorObject,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "./Messages.ts";
import type { AcpDuplex } from "./Transport.ts";

// ---- connection state: one pure reducer --------------------------------------------------------
//
// | state   | close_requested | transport_closed |
// |---------|-----------------|------------------|
// | open    | closing         | closed           |
// | closing | closing         | closed           |
// | closed  | closed          | closed           |

export const AcpConnectionPhase = {
  Open: "open",
  Closing: "closing",
  Closed: "closed",
} as const;
export type AcpConnectionPhase = (typeof AcpConnectionPhase)[keyof typeof AcpConnectionPhase];

export type AcpConnectionState =
  | { phase: typeof AcpConnectionPhase.Open }
  | { phase: typeof AcpConnectionPhase.Closing; reason: string }
  | { phase: typeof AcpConnectionPhase.Closed; reason: string };

export const AcpConnectionEventKind = {
  CloseRequested: "close_requested",
  TransportClosed: "transport_closed",
} as const;

export type AcpConnectionEvent =
  | { kind: typeof AcpConnectionEventKind.CloseRequested; reason: string }
  | { kind: typeof AcpConnectionEventKind.TransportClosed; reason: string };

export const OPEN_STATE: AcpConnectionState = { phase: AcpConnectionPhase.Open };

export function reduceAcpConnection(state: AcpConnectionState, event: AcpConnectionEvent): AcpConnectionState {
  switch (state.phase) {
    case AcpConnectionPhase.Closed:
      return state;
    case AcpConnectionPhase.Closing:
      return event.kind === AcpConnectionEventKind.TransportClosed
        ? { phase: AcpConnectionPhase.Closed, reason: state.reason }
        : state;
    case AcpConnectionPhase.Open:
      return event.kind === AcpConnectionEventKind.CloseRequested
        ? { phase: AcpConnectionPhase.Closing, reason: event.reason }
        : { phase: AcpConnectionPhase.Closed, reason: event.reason };
  }
}

// ---- errors -------------------------------------------------------------------------------------

/** A JSON-RPC error: thrown by a handler to choose the reply code, and the rejection of a request the peer answered with an error. */
export class AcpRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "AcpRpcError";
  }
  toObject(): JsonRpcErrorObject {
    return this.data === undefined ? { code: this.code, message: this.message } : { code: this.code, message: this.message, data: this.data };
  }
}

export const invalidParams = (message: string, data?: unknown) => new AcpRpcError(JsonRpcErrorCode.InvalidParams, message, data);

export class AcpClosedError extends Error {
  constructor(readonly reason: string) {
    super(`ACP connection closed: ${reason}`);
    this.name = "AcpClosedError";
  }
}

export class AcpCancelledError extends Error {
  constructor(readonly method: string) {
    super(`ACP request cancelled: ${method}`);
    this.name = "AcpCancelledError";
  }
}

// ---- diagnostics --------------------------------------------------------------------------------

export const AcpDiagnosticKind = {
  FrameError: "frame_error",
  UnknownResponse: "unknown_response",
  DuplicateResponse: "duplicate_response",
  PeerError: "peer_error",
  HandlerError: "handler_error",
  UnhandledNotification: "unhandled_notification",
} as const;

export type AcpDiagnostic =
  | { kind: typeof AcpDiagnosticKind.FrameError; error: FrameError }
  | { kind: typeof AcpDiagnosticKind.UnknownResponse; id: JsonRpcId }
  | { kind: typeof AcpDiagnosticKind.DuplicateResponse; id: JsonRpcId }
  | { kind: typeof AcpDiagnosticKind.PeerError; error: JsonRpcErrorObject }
  | { kind: typeof AcpDiagnosticKind.HandlerError; method: string; error: unknown }
  | { kind: typeof AcpDiagnosticKind.UnhandledNotification; method: string };

// ---- the connection -----------------------------------------------------------------------------

export interface AcpRequestContext {
  id: JsonRpcId;
  method: string;
  /** Aborted when the peer sends `$/cancel_request` for this request. */
  signal: AbortSignal;
}
export type AcpRequestHandler = (params: unknown, ctx: AcpRequestContext) => unknown | Promise<unknown>;
export type AcpNotificationHandler = (params: unknown) => void | Promise<void>;

export interface AcpConnectionOptions {
  onDiagnostic?: (d: AcpDiagnostic) => void;
  /** Called once when the connection reaches `closed`. */
  onClosed?: (reason: string) => void;
  /**
   * The peer's dialect has no `"jsonrpc": "2.0"` member (Codex's app-server): none is sent, and frames without it are read.
   * Default false: the header is sent and required.
   */
  omitJsonRpcHeader?: boolean;
}

export interface AcpRequestOptions {
  signal?: AbortSignal;
}

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

const SETTLED_LIMIT = 4096;

export class AcpConnection {
  private current: AcpConnectionState = OPEN_STATE;
  private nextId = 1;
  private readonly pending = new Map<JsonRpcId, Pending>();
  /** Ids already answered or cancelled: a second reply is a duplicate (answered) or silently late (cancelled). */
  private readonly settled = new Map<JsonRpcId, "answered" | "cancelled">();
  private readonly inbound = new Map<JsonRpcId, AbortController>();
  private readonly requestHandlers = new Map<string, AcpRequestHandler>();
  private readonly notificationHandlers = new Map<string, AcpNotificationHandler>();
  private readonly framer: NdjsonFramer;

  constructor(
    private readonly duplex: AcpDuplex,
    private readonly options: AcpConnectionOptions = {},
  ) {
    this.framer = new NdjsonFramer({ headerOptional: options.omitJsonRpcHeader === true });
    duplex.onData((chunk) => this.receive(chunk));
    duplex.onClose(() => this.dispatch({ kind: AcpConnectionEventKind.TransportClosed, reason: "transport closed" }));
  }

  get state(): AcpConnectionState {
    return this.current;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  onRequest(method: string, handler: AcpRequestHandler): this {
    this.requestHandlers.set(method, handler);
    return this;
  }

  onNotification(method: string, handler: AcpNotificationHandler): this {
    this.notificationHandlers.set(method, handler);
    return this;
  }

  request<R = unknown>(method: string, params?: unknown, options: AcpRequestOptions = {}): Promise<R> {
    if (this.current.phase !== AcpConnectionPhase.Open) {
      return Promise.reject(new AcpClosedError(this.current.reason));
    }
    const signal = options.signal;
    if (signal?.aborted) return Promise.reject(new AcpCancelledError(method));
    const id = this.nextId++;
    return new Promise<R>((resolve, reject) => {
      this.pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject });
      try {
        this.send(params === undefined ? { jsonrpc: "2.0", id, method } : { jsonrpc: "2.0", id, method, params });
      } catch (e) {
        this.pending.delete(id);
        reject(e);
        return;
      }
      signal?.addEventListener("abort", () => this.cancelRequest(id), { once: true });
    });
  }

  /** Send a notification. Returns false (and sends nothing) when the connection is not open. */
  notify(method: string, params?: unknown): boolean {
    if (this.current.phase !== AcpConnectionPhase.Open) return false;
    try {
      this.send(params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params });
      return true;
    } catch {
      return false;
    }
  }

  /** Close: reject pending requests, close the duplex. */
  close(reason = "closed by owner"): void {
    this.dispatch({ kind: AcpConnectionEventKind.CloseRequested, reason });
    try {
      this.duplex.close();
    } catch {
      // already closed
    }
    this.dispatch({ kind: AcpConnectionEventKind.TransportClosed, reason });
  }

  // ---- internals ----

  private dispatch(event: AcpConnectionEvent): void {
    const before = this.current;
    this.current = reduceAcpConnection(before, event);
    if (before.phase !== AcpConnectionPhase.Closed && this.current.phase === AcpConnectionPhase.Closed) {
      const reason = this.current.reason;
      const error = new AcpClosedError(reason);
      for (const p of this.pending.values()) p.reject(error);
      this.pending.clear();
      for (const ac of this.inbound.values()) ac.abort();
      this.inbound.clear();
      this.options.onClosed?.(reason);
    }
  }

  private send(message: JsonRpcMessage): void {
    if (this.options.omitJsonRpcHeader === true) {
      const { jsonrpc: _header, ...bare } = message;
      this.duplex.write(serializeMessage(bare as unknown as JsonRpcMessage));
      return;
    }
    this.duplex.write(serializeMessage(message));
  }

  private diagnose(d: AcpDiagnostic): void {
    try {
      this.options.onDiagnostic?.(d);
    } catch {
      // a diagnostic sink must not break the stream
    }
  }

  private receive(chunk: string): void {
    for (const ev of this.framer.push(chunk)) this.handleFrame(ev);
  }

  private handleFrame(ev: FrameEvent): void {
    if (!ev.ok) {
      this.diagnose({ kind: AcpDiagnosticKind.FrameError, error: ev.error });
      const code = ev.error.kind === FrameErrorKind.Parse ? JsonRpcErrorCode.ParseError : JsonRpcErrorCode.InvalidRequest;
      this.reply({ jsonrpc: "2.0", id: null, error: { code, message: ev.error.detail } });
      return;
    }
    const m = ev.message;
    if (isJsonRpcRequest(m)) void this.handleRequest(m);
    else if (isJsonRpcNotification(m)) void this.handleNotification(m);
    else this.handleResponse(m);
  }

  private reply(message: JsonRpcResponse): void {
    if (this.current.phase === AcpConnectionPhase.Closed) return;
    try {
      this.send(message);
    } catch {
      // the peer is gone; the close event follows
    }
  }

  private handleResponse(m: JsonRpcResponse): void {
    if ("error" in m && m.id === null) {
      this.diagnose({ kind: AcpDiagnosticKind.PeerError, error: m.error });
      return;
    }
    const id = m.id as JsonRpcId;
    const entry = this.pending.get(id);
    if (!entry) {
      const was = this.settled.get(id);
      if (was === "cancelled") return;
      this.diagnose({ kind: was === "answered" ? AcpDiagnosticKind.DuplicateResponse : AcpDiagnosticKind.UnknownResponse, id });
      return;
    }
    this.pending.delete(id);
    this.markSettled(id, "answered");
    if ("error" in m) entry.reject(new AcpRpcError(m.error.code, m.error.message, m.error.data));
    else entry.resolve(m.result);
  }

  private markSettled(id: JsonRpcId, how: "answered" | "cancelled"): void {
    this.settled.set(id, how);
    if (this.settled.size > SETTLED_LIMIT) {
      const oldest = this.settled.keys().next();
      if (!oldest.done) this.settled.delete(oldest.value);
    }
  }

  private cancelRequest(id: JsonRpcId): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    this.markSettled(id, "cancelled");
    entry.reject(new AcpCancelledError(entry.method));
    this.notify(AcpProtocolNotification.CancelRequest, { requestId: id });
  }

  private async handleRequest(m: JsonRpcRequest): Promise<void> {
    const handler = this.requestHandlers.get(m.method);
    if (!handler) {
      this.reply({ jsonrpc: "2.0", id: m.id, error: { code: JsonRpcErrorCode.MethodNotFound, message: `method not found: ${m.method}` } });
      return;
    }
    const ac = new AbortController();
    this.inbound.set(m.id, ac);
    try {
      const result = await handler(m.params, { id: m.id, method: m.method, signal: ac.signal });
      if (!ac.signal.aborted) this.reply({ jsonrpc: "2.0", id: m.id, result: result === undefined ? null : result });
    } catch (e) {
      if (ac.signal.aborted) return;
      if (e instanceof AcpRpcError) this.reply({ jsonrpc: "2.0", id: m.id, error: e.toObject() });
      else {
        this.diagnose({ kind: AcpDiagnosticKind.HandlerError, method: m.method, error: e });
        this.reply({
          jsonrpc: "2.0",
          id: m.id,
          error: { code: JsonRpcErrorCode.InternalError, message: e instanceof Error ? e.message : String(e) },
        });
      }
    } finally {
      if (this.inbound.get(m.id) === ac) this.inbound.delete(m.id);
    }
  }

  private async handleNotification(m: JsonRpcNotification): Promise<void> {
    if (m.method === AcpProtocolNotification.CancelRequest) {
      const requestId = (m.params as { requestId?: JsonRpcId } | undefined)?.requestId;
      const ac = requestId === undefined ? undefined : this.inbound.get(requestId);
      if (ac && requestId !== undefined) {
        this.inbound.delete(requestId);
        ac.abort();
        this.reply({ jsonrpc: "2.0", id: requestId, error: { code: AcpErrorCode.RequestCancelled, message: "request cancelled" } });
      }
      return;
    }
    const handler = this.notificationHandlers.get(m.method);
    if (!handler) {
      this.diagnose({ kind: AcpDiagnosticKind.UnhandledNotification, method: m.method });
      return;
    }
    try {
      await handler(m.params);
    } catch (e) {
      this.diagnose({ kind: AcpDiagnosticKind.HandlerError, method: m.method, error: e });
    }
  }
}
