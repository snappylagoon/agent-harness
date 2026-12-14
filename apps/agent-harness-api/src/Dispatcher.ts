import { METHODS, WireErrorCode, fromWire, toWire } from "@agent-harness/protocol";
import type { ErrorBody, MethodDef } from "@agent-harness/protocol";
import { Scope } from "@agent-harness/protocol";
import type { IHost } from "@agent-harness/host";
import { AiCallerKind, AiCallerSchema, withTimeout } from "@agent-harness/core";

import { admitHostTenant, scopeAllows } from "./Auth";
import type { ApiCaller } from "./Auth";
import { HEAD_STREAMS, HOST_BINDINGS, HOST_STREAMS } from "./Bindings";
import type { Binding, StreamBinding } from "./Bindings";
import { Download, Lines } from "./Context";
import type { ByteRange, CallContext } from "./Context";
import { jsonable } from "./Encode";
import { ApiError, describeError } from "./Errors";
import type { StreamItem } from "./Streams";
import { SERVER_VERSION, buildId } from "./Version";

// The in-process entry of the protocol: both transports (REST and the WebSocket) and an SDK's local client call it. A call is
// `{ method, params, caller }`; the params are the wire's (snake_case, what the method's schema says), the answer is the wire's too.
// It checks the caller's scope, validates the params, runs the host call of `HOST_BINDINGS`, checks and spells the result, and maps any
// failure to the protocol's coded error. It never throws for a call: a refusal is a value.

export type DispatchInput = {
  /** The dotted name, `sessions.create`. */
  readonly method: string;
  /** In wire spelling. Absent: `{}`. */
  readonly params?: unknown;
  /** Who is calling; null for a call with no token (only a public method answers it). */
  readonly caller: ApiCaller | null;
  /** `files.attach`: the raw bytes, and their media type. */
  readonly body?: Uint8Array | ReadableStream<Uint8Array>;
  readonly contentType?: string;
  /** `files.read`: the range asked for. */
  readonly range?: ByteRange;
  readonly signal?: AbortSignal;
};

export type DispatchOutput =
  | { readonly ok: true; readonly status: number; readonly data: unknown; readonly download?: Download; readonly lines?: AsyncGenerator<unknown, void, undefined> }
  | { readonly ok: false; readonly status: number; readonly error: ErrorBody };

export type SubscribeInput = Pick<DispatchInput, "method" | "params" | "caller" | "signal">;

/** A started subscription: where it begins, and its notifications. The generator ends with the stream (after an `end` item) or on `signal`. */
export type Subscription = { readonly cursor: string; readonly events: AsyncGenerator<StreamItem, void, undefined> };

export type DispatcherOptions = {
  /** The most a non-stream call may take, in seconds (default 120): `request_timeout`, 408. The host call is not cancelled. */
  readonly requestTimeoutSeconds?: number;
  /** How long a started subscription may take to find its first event before it is answered (default 400 ms). */
  readonly primeMilliseconds?: number;
  /** Whether the server is stopping: `meta.health` says so. */
  readonly closing?: () => boolean;
  readonly admission?: (method: string) => boolean;
};

export interface Dispatcher {
  (input: DispatchInput): Promise<DispatchOutput>;
  /** Start a subscription (`turns.follow`, `host.events`); throws an `ApiError` for a refusal before it starts. */
  subscribe(input: SubscribeInput): Promise<Subscription>;
  /** The methods that answer `not_implemented`: no row in `HOST_BINDINGS` (or `HOST_STREAMS`). */
  unbound(): string[];
}

const ANONYMOUS: ApiCaller = { caller: AiCallerSchema.parse({ id: "anonymous", kind: AiCallerKind.User }), tenant: "", scopes: [] };

/** The method, looked up by its dotted name; `method_not_found` when the catalogue has none. */
function methodOf(name: string): MethodDef {
  const method = Object.hasOwn(METHODS, name) ? (METHODS as unknown as Record<string, MethodDef>)[name] : undefined;
  if (method === undefined) {
    throw new ApiError(WireErrorCode.MethodNotFound, `no method ${name}`, { method: name });
  }
  return method;
}

/** The caller of a call, after the scope the method declares has been checked against the token's. */
function admit(host: IHost, method: MethodDef, caller: ApiCaller | null): ApiCaller {
  if (method.scope === Scope.Public) {
    return caller ?? ANONYMOUS;
  }
  if (caller === null) {
    throw new ApiError(WireErrorCode.Unauthenticated, "a token is required");
  }
  admitHostTenant(host, caller);
  if (!scopeAllows(caller.scopes, method.scope)) {
    throw new ApiError(WireErrorCode.ForbiddenScope, `this token lacks the scope ${method.scope}`, { required: method.scope });
  }
  return caller;
}

function parseParams(method: MethodDef, params: unknown): { readonly parsed: Record<string, unknown>; readonly sent: ReadonlySet<string> } {
  const raw = params === undefined || params === null ? {} : params;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ApiError(WireErrorCode.InvalidParams, "params must be an object");
  }
  const parsed = method.params.parse(raw) as Record<string, unknown>;
  return { parsed: fromWire(method.params, parsed) as Record<string, unknown>, sent: new Set(Object.keys(raw)) };
}

/** A host value as the method's wire result; a result the schema refuses is a bug of the binding, not of the client. */
function encodeResult(method: MethodDef, value: unknown): unknown {
  const wire = toWire(method.result, jsonable(value));
  const checked = method.result.safeParse(wire);
  if (!checked.success) {
    console.error(`api: ${method.method} produced a result its schema refuses: ${checked.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`);
    throw new ApiError(WireErrorCode.InternalError, "internal error");
  }
  return checked.data;
}

/** The dispatcher of a host. The host is the only thing it calls: never a service. */
export function createDispatcher(host: IHost, options: DispatcherOptions = {}): Dispatcher {
  const timeout = options.requestTimeoutSeconds ?? 120;
  const prime = options.primeMilliseconds ?? 400;
  const closing = options.closing ?? (() => false);
  const server = { version: SERVER_VERSION, buildId: buildId(), closing };
  const context = (caller: ApiCaller, sent: ReadonlySet<string>, input: Partial<DispatchInput>): CallContext => ({
    host,
    caller,
    sent,
    server,
    ...(input.body === undefined ? {} : { body: input.body }),
    ...(input.contentType === undefined ? {} : { contentType: input.contentType }),
    ...(input.range === undefined ? {} : { range: input.range }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });

  async function run(input: DispatchInput): Promise<DispatchOutput> {
    const method = methodOf(input.method);
    if (method.stream !== undefined) {
      throw new ApiError(WireErrorCode.MethodNotAllowed, `${method.method} is a subscription: subscribe to it`, { method: method.method });
    }
    const caller = admit(host, method, input.caller);
    if (options.admission?.(method.method) === false) throw new ApiError(WireErrorCode.ShuttingDown, "deployment admission is closed");
    const binding: Binding | undefined = HOST_BINDINGS[method.method];
    if (binding === undefined) {
      throw new ApiError(WireErrorCode.NotImplemented, `${method.method} is not implemented yet: the host has no ${method.host === "NEW" ? "method for it" : method.host}`, { method: method.method, host: method.host });
    }
    const { parsed, sent } = parseParams(method, input.params);
    const call = context(caller, sent, input);
    const value = await withTimeout(timeout, async () => await binding(call, parsed), () => new ApiError(WireErrorCode.RequestTimeout, `the call took more than ${timeout} s`));
    if (value instanceof Download) {
      return { ok: true, status: value.range === null ? 200 : 206, data: null, download: value };
    }
    if (value instanceof Lines) {
      return { ok: true, status: 200, data: null, lines: value.lines };
    }
    return { ok: true, status: call.status ?? method.rest?.status ?? 200, data: encodeResult(method, value) };
  }

  const dispatch = async (input: DispatchInput): Promise<DispatchOutput> => {
    try {
      return await run(input);
    } catch (error) {
      const { status, error: body } = describeError(error);
      return { ok: false, status, error: body };
    }
  };

  async function subscribe(input: SubscribeInput): Promise<Subscription> {
    try {
      const method = methodOf(input.method);
      if (method.stream === undefined) {
        throw new ApiError(WireErrorCode.MethodNotAllowed, `${method.method} is not a subscription`, { method: method.method });
      }
      const caller = admit(host, method, input.caller);
      if (options.admission?.(method.method) === false) throw new ApiError(WireErrorCode.ShuttingDown, "deployment admission is closed");
      const binding: StreamBinding | undefined = HOST_STREAMS[method.method];
      if (binding === undefined) {
        throw new ApiError(WireErrorCode.NotImplemented, `${method.method} is not implemented yet: the host has no event source for it`, { method: method.method, host: method.host });
      }
      const { parsed, sent } = parseParams(method, input.params);
      const call = context(caller, sent, input);
      // a log stream with no `after` starts live from the head, and the head is its starting cursor (a client that sees no event can still resume)
      const head = HEAD_STREAMS.has(method.method) && (parsed["after"] === undefined || parsed["after"] === "") ? await (await call.host.bus()).head() : 0;
      const params = head > 0 ? { ...parsed, after: String(head) } : parsed;
      const events = binding(call, params);
      const after = typeof params["after"] === "string" && params["after"] !== "" ? params["after"] : "0";
      return { cursor: after, events: await primed(events, prime, () => admitHostTenant(host, caller)) };
    } catch (error) {
      const { status: _status, error: body } = describeError(error);
      throw ApiError.fromBody(body);
    }
  }

  return Object.assign(dispatch, {
    subscribe,
    unbound: (): string[] =>
      Object.values(METHODS as unknown as Record<string, MethodDef>)
        .filter((method) => (method.stream === undefined ? HOST_BINDINGS[method.method] : HOST_STREAMS[method.method]) === undefined)
        .map((method) => method.method),
  });
}

/**
 * Read a subscription's first event for up to `ms`, so a refusal that comes before it (no such session) is an error of the request and
 * not a first notification; a feed with nothing yet is answered anyway and read on.
 */
async function primed(events: AsyncGenerator<StreamItem, void, undefined>, ms: number, admitDelivery: () => void): Promise<AsyncGenerator<StreamItem, void, undefined>> {
  const first = events.next();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    first.then(
      (result) => ({ result }) as const,
      (error: unknown) => ({ error }) as const,
    ),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
    }),
  ]);
  clearTimeout(timer);
  if (outcome !== null && "error" in outcome) {
    throw outcome.error;
  }
  return (async function* resumed() {
    try {
      const head = await first;
      if (head.done === true) {
        return;
      }
      // Priming may have buffered this item before a tenant remount. Admission belongs at delivery, including the cached head.
      admitDelivery();
      yield head.value;
      for await (const item of events) {
        admitDelivery();
        yield item;
      }
    } finally {
      await events.return(undefined).catch(() => undefined);
    }
  })();
}
