import type { IHost } from "@agent-harness/host";

import type { ApiCaller } from "./Auth";

export type ByteRange = { readonly start?: number; readonly end?: number; readonly suffix?: number };

export class Download {
  constructor(
    readonly stream: ReadableStream<Uint8Array>,
    readonly mediaType: string,
    readonly name: string,
    readonly size: number,
    readonly range: { readonly start: number; readonly end: number } | null,
  ) {}
}

export type CallContext = {
  readonly host: IHost;
  readonly caller: ApiCaller;
  readonly sent: ReadonlySet<string>;
  readonly body?: Uint8Array | ReadableStream<Uint8Array>;
  readonly contentType?: string;
  readonly range?: ByteRange;
  readonly signal?: AbortSignal;
  readonly server: { readonly version: string; readonly buildId: string; readonly closing: () => boolean };
  status?: number;
};

export class Lines {
  constructor(readonly lines: AsyncGenerator<unknown, void, undefined>) {}
}
