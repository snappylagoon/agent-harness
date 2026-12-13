import type { IHost } from "@agent-harness/host";

import type { ApiCaller } from "./Auth";

/** A byte range of a download as HTTP states it: both ends inclusive; `suffix` is "the last N bytes". */
export type ByteRange = { readonly start?: number; readonly end?: number; readonly suffix?: number };

/** What a file download is: the bytes as a stream, and what a transport needs to describe them. `range` is resolved, both ends inclusive. */
export class Download {
  constructor(
    readonly stream: ReadableStream<Uint8Array>,
    readonly mediaType: string,
    readonly name: string,
    readonly size: number,
    readonly range: { readonly start: number; readonly end: number } | null,
  ) {}
}

/** What a binding sees besides its params. */
export type CallContext = {
  readonly host: IHost;
  /** The caller; for a public method with no token, a placeholder with no scopes. */
  readonly caller: ApiCaller;
  /** The names of the params the client sent, before the schema's defaults (a binding can refuse what the host cannot do yet). */
  readonly sent: ReadonlySet<string>;
  /** `files.attach`: the raw body and its media type. */
  readonly body?: Uint8Array | ReadableStream<Uint8Array>;
  readonly contentType?: string;
  /** `files.read`: the range asked for. */
  readonly range?: ByteRange;
  readonly signal?: AbortSignal;
  readonly server: { readonly version: string; readonly buildId: string; readonly closing: () => boolean };
  /** A binding sets it to answer with a status other than the method's own (`sessions.create`: 200 for an existing session). */
  status?: number;
};

/** What an `ndjson` answer is (`traces.turn.read`): its lines in order, each already the wire's JSON value. */
export class Lines {
  constructor(readonly lines: AsyncGenerator<unknown, void, undefined>) {}
}
