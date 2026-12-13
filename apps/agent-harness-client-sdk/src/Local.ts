import type { MethodDef } from "@agent-harness/protocol";
import { ErrorEnvelope } from "@agent-harness/protocol";

import { AgentError, CLIENT_ERROR_CODES, toAgentError } from "./AgentError";
import { buildClient, makeDownload, rawStreamOf } from "./Client";
import type { DownloadParts, RawStream, Transport } from "./Client";
import type { AgentClient, CallOptions, LocalCaller, RawNotification, UploadBody, UploadOptions } from "./Types";

/** What the client hands the injected `dispatch`: the logical method and its params in wire spelling (as the REST body would carry them). */
export type DispatchRequest = {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly caller?: LocalCaller;
  /** `files.attach`: the bytes, as the caller gave them. */
  readonly body?: UploadBody;
  readonly contentType?: string;
  /** `files.read`: a `Range` such as `bytes=0-99`. */
  readonly range?: string;
  readonly signal?: AbortSignal;
};

/**
 * Answers one request: the method's `data` in wire spelling, or the error envelope `{ ok: false, error }`; `{ ok: true, data }` is
 * accepted too. A binary method (`files.read`) answers `{ body, contentType?, status?, ... }` (`DownloadParts`), an `ndjson` method an
 * array or an async iterable of lines.
 */
export type Dispatch = (request: DispatchRequest) => Promise<unknown>;

export type LocalSubscribeRequest = {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly caller?: LocalCaller;
  readonly signal?: AbortSignal;
};

/** Opens a subscription: the notifications in order, from `params.after` when the method takes one. It may end by itself (after `feed.end`) or throw an error body. */
export type LocalSubscribe = (request: LocalSubscribeRequest) => AsyncIterable<RawNotification>;

export type LocalClientOptions = {
  /** The streams (`turns.follow`, the `*.watch` methods and `host.events`). Without it a subscription is an `unsupported` error. */
  readonly subscribe?: LocalSubscribe;
  /** The caller of every call, unless a call names its own. */
  readonly caller?: LocalCaller;
};

const hasIdempotencyParam = (def: MethodDef): boolean => "idempotency_key" in ((def.params as unknown as { shape?: Record<string, unknown> }).shape ?? {});

/** `{ ok: false, error }` is an error, `{ ok: true, data }` is its data, anything else is the data itself. */
function unwrap(outcome: unknown): unknown {
  const failed = ErrorEnvelope.safeParse(outcome);
  if (failed.success) {
    throw AgentError.fromBody(failed.data.error);
  }
  if (typeof outcome === "object" && outcome !== null && (outcome as { ok?: unknown }).ok === true && "data" in outcome && Object.keys(outcome).length === 2) {
    return (outcome as { data: unknown }).data;
  }
  return outcome;
}

class LocalTransport implements Transport {
  readonly kind = "local" as const;

  constructor(
    private readonly dispatch: Dispatch,
    private readonly options: LocalClientOptions,
  ) {}

  private async send(def: MethodDef, wire: Record<string, unknown>, options: UploadOptions, body?: UploadBody): Promise<unknown> {
    const params = options.idempotencyKey !== undefined && hasIdempotencyParam(def) && wire.idempotency_key === undefined ? { ...wire, idempotency_key: options.idempotencyKey } : wire;
    const caller = options.caller ?? this.options.caller;
    try {
      return unwrap(
        await this.dispatch({
          method: def.method,
          params,
          ...(caller === undefined ? {} : { caller }),
          ...(body === undefined ? {} : { body }),
          ...(options.contentType === undefined ? {} : { contentType: options.contentType }),
          ...(options.range === undefined ? {} : { range: options.range }),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        }),
      );
    } catch (error) {
      throw toAgentError(error);
    }
  }

  async request(def: MethodDef, wire: Record<string, unknown>, options: UploadOptions, body?: UploadBody): Promise<unknown> {
    options.signal?.throwIfAborted();
    const data = await this.send(def, wire, options, body);
    if (def.rest?.response !== "binary") {
      return data;
    }
    const parts = data as Partial<DownloadParts> & Pick<DownloadParts, "body">;
    return makeDownload({ ...parts, status: parts.status ?? 200 });
  }

  async *lines(def: MethodDef, wire: Record<string, unknown>, options: CallOptions): AsyncIterable<unknown> {
    const data = await this.send(def, wire, options);
    if (Array.isArray(data)) {
      yield* data;
    } else {
      yield* data as AsyncIterable<unknown>;
    }
  }

  subscribe(def: MethodDef, wire: Record<string, unknown>, options: CallOptions): RawStream {
    const open = this.options.subscribe;
    if (open === undefined) {
      throw new AgentError({ code: CLIENT_ERROR_CODES.unsupported, message: `${def.method}: this local client has no subscribe function` });
    }
    const caller = options.caller ?? this.options.caller;
    return rawStreamOf(open({ method: def.method, params: wire, ...(caller === undefined ? {} : { caller }), ...(options.signal === undefined ? {} : { signal: options.signal }) }), options.signal);
  }

  async close(): Promise<void> {}
}

/** The same `AgentClient` as `createClient`, over an injected `dispatch` (and `subscribe` for streams): no network, no server code. */
export function createLocalClient(dispatch: Dispatch, options: LocalClientOptions = {}): AgentClient {
  return buildClient(new LocalTransport(dispatch, options));
}
