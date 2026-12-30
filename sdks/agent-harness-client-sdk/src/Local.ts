import type { MethodDef } from "@agent-harness/protocol/transport";
import { ErrorEnvelope } from "@agent-harness/protocol/transport";

import { AgentError, CLIENT_ERROR_CODES, toAgentError } from "./AgentError";
import { buildClient, makeDownload, rawStreamOf } from "./Client";
import type { DownloadParts, RawStream, Transport } from "./Client";
import type { AgentClient, CallOptions, LocalCaller, RawNotification, UploadBody, UploadOptions } from "./Types";

export type DispatchRequest = {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly caller?: LocalCaller;
  readonly body?: UploadBody;
  readonly contentType?: string;
  readonly range?: string;
  readonly signal?: AbortSignal;
};

export type Dispatch = (request: DispatchRequest) => Promise<unknown>;

export type LocalSubscribeRequest = {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly caller?: LocalCaller;
  readonly signal?: AbortSignal;
};

export type LocalSubscribe = (request: LocalSubscribeRequest) => AsyncIterable<RawNotification>;

export type LocalClientOptions = {
  readonly subscribe?: LocalSubscribe;
  readonly caller?: LocalCaller;
};

const hasIdempotencyParam = (def: MethodDef): boolean => "idempotency_key" in ((def.params as unknown as { shape?: Record<string, unknown> }).shape ?? {});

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
  private readonly streams = new Set<RawStream>();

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
    if (options.signal?.aborted) throw new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The call was aborted" });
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
    if (options.signal?.aborted) return rawStreamOf({ async *[Symbol.asyncIterator]() {} }, options.signal);
    const open = this.options.subscribe;
    if (open === undefined) {
      throw new AgentError({ code: CLIENT_ERROR_CODES.unsupported, message: `${def.method}: this local client has no subscribe function` });
    }
    const caller = options.caller ?? this.options.caller;
    let stream: RawStream | undefined;
    stream = rawStreamOf(open({ method: def.method, params: wire, ...(caller === undefined ? {} : { caller }), ...(options.signal === undefined ? {} : { signal: options.signal }) }), options.signal, () => {
      if (stream !== undefined) this.streams.delete(stream);
    });
    if (!options.signal?.aborted) this.streams.add(stream);
    return stream;
  }

  async close(): Promise<void> {
    const streams = [...this.streams];
    this.streams.clear();
    await Promise.all(streams.map((stream) => stream.close()));
  }
}

export function createLocalClient(dispatch: Dispatch, options: LocalClientOptions = {}): AgentClient {
  return buildClient(new LocalTransport(dispatch, options));
}
