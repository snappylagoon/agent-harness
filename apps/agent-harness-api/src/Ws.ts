import { AuthHello, ClientControl, ClosedReasonCode, GoodbyeReason, METHODS, PROTOCOL_VERSION, WS_SUBPROTOCOL, WireErrorCode, WsCloseCode, frameKind, negotiate } from "@agent-harness/protocol";
import type { MethodDef } from "@agent-harness/protocol";
import type { ServerWebSocket } from "bun";

import { admitHostTenant, authenticate } from "./Auth";
import type { ApiCaller } from "./Auth";
import type { Dispatcher } from "./Dispatcher";
import type { StreamItem } from "./Streams";
import { ApiError, describeError } from "./Errors";
import { WS_START, wsRoute, wsStep } from "./WsConnection";
import type { WsConn, WsConnEvent } from "./WsConnection";
import type { RequestTracker } from "./Requests";

import type { IHost } from "@agent-harness/host";


export type WsOptions = {
  readonly heartbeatSeconds: number;
  readonly authTimeoutSeconds: number;
  readonly maxSubscriptions: number;
  readonly maxConnections: number;
  readonly maxFrameBytes: number;
  readonly highWaterBytes: number;
  readonly lagSeconds: number;
  readonly revalidateSeconds: number;
};

export const DEFAULT_WS_OPTIONS: WsOptions = {
  heartbeatSeconds: 20,
  authTimeoutSeconds: 5,
  maxSubscriptions: 64,
  maxConnections: 64,
  maxFrameBytes: 1024 * 1024,
  highWaterBytes: 1024 * 1024,
  lagSeconds: 30,
  revalidateSeconds: 60,
};

export type WsData = {
  readonly id: number;
  conn: WsConn;
  lastSeen: number;
  readonly subs: Map<string, AbortController>;
  readonly presence: Set<string>;
  readonly inflight: Map<string | number, AbortController>;
  readonly subscriptionRequests: Map<string | number, string>;
  readonly timers: ReturnType<typeof setTimeout>[];
};

type Socket = ServerWebSocket<WsData>;

export type WsDeps = {
  readonly host: IHost;
  readonly dispatch: Dispatcher;
  readonly options: WsOptions;
  readonly closing: () => boolean;
  readonly requests?: RequestTracker;
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const wsUpgradeHeaders = (request: Request): Record<string, string> =>
  (request.headers.get("sec-websocket-protocol") ?? "").split(",").some((name) => name.trim() === WS_SUBPROTOCOL) ? { "Sec-WebSocket-Protocol": WS_SUBPROTOCOL } : {};

export function createWebSocketHandlers(deps: WsDeps) {
  const { options } = deps;
  const sockets = new Set<Socket>();
  let nextConnection = 0;
  let nextSub = 0;

  const send = (ws: Socket, frame: unknown): boolean => ws.send(JSON.stringify(frame)) !== 0;
  const errorFrame = (error: unknown) => describeError(error).error;
  const advance = (ws: Socket, event: WsConnEvent): void => {
    ws.data.conn = wsStep(ws.data.conn, event);
  };
  const callerOf = (ws: Socket): ApiCaller | null => (ws.data.conn.kind === "authenticated" ? ws.data.conn.caller : null);
  const close = (ws: Socket, code: number, reason: string): void => {
    advance(ws, { kind: "close" });
    teardown(ws);
    ws.close(code, reason);
  };

  function teardown(ws: Socket): void {
    for (const timer of ws.data.timers.splice(0)) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    for (const abort of ws.data.subs.values()) {
      abort.abort();
    }
    ws.data.subs.clear();
    for (const abort of ws.data.inflight.values()) abort.abort();
    ws.data.inflight.clear();
    ws.data.subscriptionRequests.clear();
    for (const clientId of ws.data.presence) {
      deps.host.removePresence(clientId);
    }
    ws.data.presence.clear();
  }

  function removeSub(ws: Socket, sub: string): void {
    ws.data.subs.delete(sub);
    for (const [id, owned] of ws.data.subscriptionRequests) {
      if (owned === sub) ws.data.subscriptionRequests.delete(id);
    }
  }

  async function hello(ws: Socket, text: string): Promise<void> {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return close(ws, WsCloseCode.MalformedFrame, "not JSON");
    }
    const parsed = AuthHello.safeParse(value);
    if (!parsed.success) {
      send(ws, { ctl: "auth.error", error: errorFrame(new ApiError(WireErrorCode.InvalidParams, "the first message must be auth.hello with a token and a protocol range")) });
      return close(ws, WsCloseCode.MalformedFrame, "auth.hello expected");
    }
    const version = negotiate(parsed.data.protocol);
    if (version === null) {
      send(ws, { ctl: "auth.error", error: errorFrame(new ApiError(WireErrorCode.ProtocolVersionUnsupported, `this server speaks protocol versions ${PROTOCOL_VERSION} to ${PROTOCOL_VERSION}`)) });
      return close(ws, WsCloseCode.NoCommonVersion, "no common protocol version");
    }
    let caller: ApiCaller;
    try {
      caller = await authenticate(deps.host, parsed.data.token, ws.remoteAddress);
      admitHostTenant(deps.host, caller);
    } catch (error) {
      if (ws.data.conn.kind !== "authenticating") {
        return;
      }
      send(ws, { ctl: "auth.error", error: errorFrame(error) });
      return close(ws, WsCloseCode.Unauthenticated, "unauthenticated");
    }
    if (ws.data.conn.kind !== "authenticating") {
      return;
    }
    const info = await deps.dispatch({ method: "meta.info", caller });
    if (ws.data.conn.kind !== "authenticating") {
      return;
    }
    if (!info.ok) {
      return close(ws, WsCloseCode.InternalError, "meta.info failed");
    }
    advance(ws, { kind: "authenticated", caller, token: parsed.data.token });
    send(ws, {
      ctl: "auth.ok",
      protocol: version,
      caller: { id: caller.caller.id, name: caller.caller.name ?? null, kind: caller.caller.kind },
      tenant: caller.tenant,
      features: (info.data as { features: unknown }).features,
      limits: { max_frame_bytes: options.maxFrameBytes, max_subscriptions: options.maxSubscriptions, heartbeat_seconds: options.heartbeatSeconds },
    });
  }

  async function writable(ws: Socket, abort: AbortSignal): Promise<boolean> {
    const since = Date.now();
    while (ws.getBufferedAmount() > options.highWaterBytes) {
      if (abort.aborted || Date.now() - since > options.lagSeconds * 1000) {
        return false;
      }
      await sleep(20);
    }
    return !abort.aborted;
  }

  async function pump(ws: Socket, sub: string, events: AsyncGenerator<StreamItem, void, undefined>, abort: AbortController, from: string): Promise<void> {
    let cursor = from;
    try {
      for (;;) {
        if (!(await writable(ws, abort.signal))) {
          if (!abort.signal.aborted) {
            send(ws, { ctl: "closed", sub, reason: ClosedReasonCode.Lagged, cursor });
          }
          return;
        }
        const next = await events.next();
        if (abort.signal.aborted) {
          return;
        }
        if (next.done === true) {
          send(ws, { ctl: "closed", sub, reason: ClosedReasonCode.Ended });
          return;
        }
        if (next.value.lagged === true) {
          send(ws, { ctl: "closed", sub, reason: ClosedReasonCode.Lagged, cursor: next.value.cursor });
          return;
        }
        cursor = next.value.cursor === "" ? cursor : next.value.cursor;
        if (!send(ws, { sub, cursor: next.value.cursor, event: next.value.event })) {
          return;
        }
        if (next.value.end === true) {
          send(ws, { ctl: "closed", sub, reason: ClosedReasonCode.Ended });
          return;
        }
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        send(ws, { ctl: "closed", sub, reason: ClosedReasonCode.Error, error: errorFrame(error) });
      }
    } finally {
      removeSub(ws, sub);
      void events.return(undefined).catch(() => undefined);
    }
  }

  async function subscribe(ws: Socket, id: string | number, method: MethodDef, params: unknown, caller: ApiCaller, abort: AbortController): Promise<void> {
    if (ws.data.subs.size >= options.maxSubscriptions) {
      send(ws, { id, error: errorFrame(new ApiError(WireErrorCode.TooManySubscriptions, `a connection may hold ${options.maxSubscriptions} subscriptions`)) });
      return;
    }
    const sub = `s_${++nextSub}`;
    ws.data.subs.set(sub, abort);
    ws.data.subscriptionRequests.set(id, sub);
    try {
      const started = await deps.dispatch.subscribe({ method: method.method, params, caller, signal: abort.signal });
      if (abort.signal.aborted || ws.data.conn.kind !== "authenticated") {
        abort.abort();
        void started.events.return(undefined).catch(() => undefined);
        removeSub(ws, sub);
        return;
      }
      send(ws, { id, result: { sub, cursor: started.cursor } });
      void pump(ws, sub, started.events, abort, started.cursor);
    } catch (error) {
      removeSub(ws, sub);
      if (!abort.signal.aborted && ws.data.conn.kind === "authenticated") {
        send(ws, { id, error: errorFrame(error) });
      }
    }
  }

  async function request(ws: Socket, caller: ApiCaller, frame: { id: string | number; method: string; params: unknown }): Promise<void> {
    if (ws.data.inflight.has(frame.id) || ws.data.subscriptionRequests.has(frame.id)) {
      send(ws, { id: frame.id, error: errorFrame(new ApiError(WireErrorCode.InvalidParams, "a request with this ID is already in flight")) });
      return;
    }
    const abort = new AbortController();
    ws.data.inflight.set(frame.id, abort);
    try {
      const method = Object.hasOwn(METHODS, frame.method) ? (METHODS as unknown as Record<string, MethodDef>)[frame.method] : undefined;
      if (method?.stream !== undefined) {
        return await subscribe(ws, frame.id, method, frame.params, caller, abort);
      }
      if (method !== undefined && method.transport === "rest") {
        send(ws, { id: frame.id, error: errorFrame(new ApiError(WireErrorCode.MethodNotAllowed, `${method.method} is a REST method`, { method: method.method })) });
        return;
      }
      const end = deps.requests?.begin(`ws ${frame.method}`, true);
      const output = await deps.dispatch({ method: frame.method, params: frame.params, caller, signal: abort.signal }).finally(() => end?.());
      const clientId = output.ok && frame.method === "presence.set" ? (frame.params as { client_id?: unknown }).client_id : undefined;
      if (typeof clientId === "string") {
        if (ws.data.conn.kind === "authenticated") {
          ws.data.presence.add(clientId);
        } else {
          deps.host.removePresence(clientId);
        }
      }
      if (abort.signal.aborted || ws.data.conn.kind !== "authenticated") {
        return;
      }
      send(ws, output.ok ? { id: frame.id, result: output.data } : { id: frame.id, error: output.error });
    } finally {
      if (ws.data.inflight.get(frame.id) === abort) ws.data.inflight.delete(frame.id);
    }
  }

  async function revalidate(ws: Socket): Promise<void> {
    const conn = ws.data.conn;
    if (conn.kind !== "authenticated") {
      return;
    }
    try {
      const current = await authenticate(deps.host, conn.token, ws.remoteAddress);
      admitHostTenant(deps.host, current);
      if (JSON.stringify(current.caller) !== JSON.stringify(conn.caller.caller)
        || current.tenant !== conn.caller.tenant
        || current.tokenId !== conn.caller.tokenId
        || JSON.stringify([...current.scopes].sort()) !== JSON.stringify([...conn.caller.scopes].sort())
        || JSON.stringify(current.limits) !== JSON.stringify(conn.caller.limits)) {
        throw new ApiError(WireErrorCode.Unauthenticated, "the token authority changed");
      }
    } catch {
      if (ws.data.conn !== conn) {
        return;
      }
      for (const sub of ws.data.subs.keys()) {
        send(ws, { ctl: "closed", sub, reason: ClosedReasonCode.AccessLost, error: errorFrame(new ApiError(WireErrorCode.Unauthenticated, "the token is no longer valid")) });
      }
      close(ws, WsCloseCode.Unauthenticated, "token no longer valid");
    }
  }

  async function message(ws: Socket, text: string): Promise<void> {
    ws.data.lastSeen = Date.now();
    switch (wsRoute(ws.data.conn)) {
      case "hello":
        advance(ws, { kind: "hello" });
        return await hello(ws, text);
      case "refuse":
        return close(ws, WsCloseCode.MalformedFrame, "a frame while auth.hello is being answered");
      case "drop":
        return;
      case "serve":
        break;
    }
    const caller = callerOf(ws);
    if (caller === null) {
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return close(ws, WsCloseCode.MalformedFrame, "not JSON");
    }
    const kind = frameKind(value);
    const frame = value as Record<string, unknown>;
    if (kind === "request" && (typeof frame["id"] === "string" || Number.isInteger(frame["id"])) && typeof frame["method"] === "string") {
      const params = frame["params"] ?? {};
      return await request(ws, caller, { id: frame["id"] as string | number, method: frame["method"], params });
    }
    if (kind === "control") {
      const checked = ClientControl.safeParse(frame);
      if (!checked.success || checked.data.ctl === "auth.hello") return close(ws, WsCloseCode.MalformedFrame, "invalid control frame");
      switch (frame["ctl"]) {
        case "cancel": {
          const id = frame["id"] as string | number;
          const admitted = ws.data.subscriptionRequests.get(id);
          const abort = ws.data.inflight.get(id) ?? (admitted === undefined ? undefined : ws.data.subs.get(admitted));
          abort?.abort();
          for (const [sub, owner] of ws.data.subs) {
            if (owner === abort) removeSub(ws, sub);
          }
          return;
        }
        case "ping":
          send(ws, { ctl: "pong", t: frame["t"] });
          return;
        case "pong":
          return;
        case "unsubscribe": {
          const sub = String(frame["sub"]);
          const abort = ws.data.subs.get(sub);
          if (abort === undefined) {
            send(ws, { ctl: "closed", sub, reason: ClosedReasonCode.Error, error: errorFrame(new ApiError(WireErrorCode.SubscriptionNotFound, `no subscription ${sub}`)) });
            return;
          }
          abort.abort();
          removeSub(ws, sub);
          send(ws, { ctl: "unsubscribed", sub });
          return;
        }
        default:
          return;
      }
    }
    close(ws, WsCloseCode.MalformedFrame, "not a request or a control message");
  }

  return {
    sockets,
    websocket: {
      maxPayloadLength: options.maxFrameBytes,
      perMessageDeflate: false,
      open(ws: Socket) {
        if (deps.closing()) {
          send(ws, { ctl: "goodbye", reason: GoodbyeReason.ShuttingDown });
          return ws.close(WsCloseCode.GoingAway, "shutting down");
        }
        if (sockets.size >= options.maxConnections) {
          return ws.close(WsCloseCode.ConnectionLimit, "too many connections");
        }
        sockets.add(ws);
        ws.data.lastSeen = Date.now();
        ws.data.timers.push(
          setTimeout(() => {
            if (ws.data.conn.kind === "unauthenticated" || ws.data.conn.kind === "authenticating") {
              close(ws, WsCloseCode.Unauthenticated, "auth.hello timeout");
            }
          }, options.authTimeoutSeconds * 1000),
          setInterval(() => {
            if (Date.now() - ws.data.lastSeen > options.heartbeatSeconds * 2500) {
              return close(ws, WsCloseCode.HeartbeatTimeout, "heartbeat timeout");
            }
            if (ws.data.conn.kind === "authenticated") {
              send(ws, { ctl: "ping", t: Date.now() });
            }
          }, options.heartbeatSeconds * 1000),
        );
        if (options.revalidateSeconds > 0) {
          ws.data.timers.push(setInterval(() => void revalidate(ws), options.revalidateSeconds * 1000));
        }
      },
      async message(ws: Socket, data: string | Buffer) {
        if (typeof data !== "string") {
          return close(ws, WsCloseCode.MalformedFrame, "text frames only");
        }
        try {
          await message(ws, data);
        } catch (error) {
          console.error(`api: websocket ${ws.data.id}: ${error instanceof Error ? error.message : String(error)}`);
          close(ws, WsCloseCode.InternalError, "internal error");
        }
      },
      close(ws: Socket) {
        advance(ws, { kind: "closed" });
        teardown(ws);
        sockets.delete(ws);
      },
    },
    newData: (): WsData => ({ id: ++nextConnection, conn: WS_START, lastSeen: Date.now(), subs: new Map(), presence: new Set(), inflight: new Map(), subscriptionRequests: new Map(), timers: [] }),
    goodbye(): void {
      for (const ws of sockets) {
        send(ws, { ctl: "goodbye", reason: GoodbyeReason.ShuttingDown });
        close(ws, WsCloseCode.GoingAway, "shutting down");
      }
    },
  };
}
