import type { MethodName, Methods } from "@agent-harness/protocol";
import type { z } from "zod";

import type { PluginCollection } from "./PluginData";

// The types of the client are derived from the registry: the params and results are the zod schemas (wire spelling, snake_case)
// turned to the SDK's camelCase at the type level, the same rule `toWire` and `fromWire` apply at run time.

/** `session_id` to `sessionId`, `input_cache_write_1h` to `inputCacheWrite1h`. */
export type CamelKey<S extends string> = S extends `${infer Head}_${infer Letter}${infer Rest}` ? `${Head}${Uppercase<Letter>}${CamelKey<Rest>}` : S;

/** A wire type with every object key in camelCase (open maps keep their keys: a `Record<string, T>` has no literal keys to change). */
export type Camelize<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly unknown[]
    ? { [K in keyof T]: Camelize<T[K]> }
    : T extends object
      ? { [K in keyof T as K extends string ? CamelKey<K> : K]: Camelize<T[K]> }
      : T;

/** What the caller of an in-process client is (the host's `AiCaller`; the SDK does not interpret it). */
export type LocalCaller = Readonly<Record<string, unknown>>;

export type CallOptions = {
  /** Abort the call (or end the stream). */
  readonly signal?: AbortSignal;
  /** Sent as the `Idempotency-Key` header (REST) or the `idempotency_key` param (in process) of a method that takes one. */
  readonly idempotencyKey?: string;
  /** Extra request headers (REST only). */
  readonly headers?: Readonly<Record<string, string>>;
  /** `files.read`: a `Range` header such as `bytes=0-99`; the answer is then a 206. */
  readonly range?: string;
  /** A subscription over the socket: called after every successful re-subscribe (not the first) with the head of the log the subscribe answered, so the app can refetch what it shows. */
  readonly onReconnected?: (info: { readonly head: number | null }) => void;
  /** A subscription over the socket: the most notifications queued for a slow consumer (default 1000). Past it the backlog is dropped and one `{ kind: "gap", floor, head }` item takes its place. */
  readonly maxQueue?: number;
  /** In process only: the caller of this call, instead of the client's default. */
  readonly caller?: LocalCaller;
};

/** The bytes of an upload: a `Blob`, bytes, text or a stream. */
export type UploadBody = Blob | Uint8Array | ArrayBuffer | string | ReadableStream<Uint8Array>;

export type UploadOptions = CallOptions & {
  /** The media type; a `Blob`'s own type, else `application/octet-stream`. */
  readonly contentType?: string;
};

/** The answer of `files.read`: the headers, and the bytes as a stream or all at once. */
export type FileDownload = {
  /** 200, or 206 for a range. */
  readonly status: number;
  readonly contentType: string | null;
  /** The length of this response's body, when known. */
  readonly contentLength: number | null;
  /** The `Content-Range` of a 206. */
  readonly contentRange: string | null;
  /** The bytes, streamed. Read it once: `bytes()` and `blob()` consume it. */
  readonly body: ReadableStream<Uint8Array>;
  bytes(): Promise<Uint8Array>;
  blob(): Promise<Blob>;
  text(): Promise<string>;
};

/** One notification of a subscription, before the case mapping. */
export type RawNotification = { readonly cursor: string; readonly event: unknown };

/** The events of a subscription. Iterate with `for await`; `break` or `close()` unsubscribes. A dropped socket reconnects and resumes with no gap and no duplicate. */
export interface EventStream<E> extends AsyncIterableIterator<E> {
  /** The cursor of the last event delivered, or null before the first. */
  readonly cursor: string | null;
  /** End the stream and unsubscribe. Safe to call twice. */
  close(): Promise<void>;
}

type MethodOf<M extends MethodName> = Methods[M];
type ParamsOf<M extends MethodName> = Camelize<z.input<MethodOf<M>["params"]>>;

/** The params a method takes, in camelCase. */
export type MethodParams<M extends MethodName> = ParamsOf<M>;
/** What a method's `data` is, in camelCase. */
export type MethodResult<M extends MethodName> = Camelize<z.output<MethodOf<M>["result"]>>;
/** One version of a file-backed document without its content (`versions.list`), in camelCase. */
export type VersionSummary = MethodResult<"versions.list">["items"][number];
/** One key of a kind that has a history (`versions.keys`). */
export type VersionKey = MethodResult<"versions.keys">["items"][number];
/** A version with its stored content (`versions.get`). */
export type VersionDocument = MethodResult<"versions.get">;
/** An immutable catalogue revision with exact executable source. */
export type AutomationScriptDocument = MethodResult<"automation.scripts.get">;
/** One active catalogue entry, without executable source. */
export type AutomationScriptSummary = MethodResult<"automation.scripts.list">["items"][number];
export type AutomationRun = MethodResult<"automation.runs.get">;
export type AutomationGrant = MethodResult<"automation.grants.get">;
export type AutomationArtifact = MethodResult<"automation.artifacts.list">["items"][number];
/** What changed between two versions (`versions.diff`): structured changes plus the line hunks of text values. */
export type VersionDiff = MethodResult<"versions.diff">;
/** What a subscription pushes, in camelCase. */
export type MethodEvent<M extends MethodName> = MethodOf<M> extends { readonly stream: { readonly event: infer E extends z.ZodType } }
  ? Camelize<z.output<E>>
  : never;

type Args<M extends MethodName, Options> = {} extends ParamsOf<M> ? [params?: ParamsOf<M>, options?: Options] : [params: ParamsOf<M>, options?: Options];

/** The signature of one operation. A raw-body method takes the bytes after the params, a binary answer is a `FileDownload`, an `ndjson` answer and a subscription are async iterables. */
export type ClientFn<M extends MethodName> = MethodOf<M> extends { readonly rest: { readonly body: "raw" } }
  ? (params: ParamsOf<M>, body: UploadBody, options?: UploadOptions) => Promise<MethodResult<M>>
  : MethodOf<M> extends { readonly rest: { readonly response: "binary" } }
    ? (...args: Args<M, CallOptions>) => Promise<FileDownload>
    : MethodOf<M> extends { readonly rest: { readonly response: "ndjson" } }
      ? (...args: Args<M, CallOptions>) => AsyncIterable<MethodResult<M>>
      : MethodOf<M> extends { readonly stream: unknown }
        ? (...args: Args<M, CallOptions>) => EventStream<MethodEvent<M>>
        : (...args: Args<M, CallOptions>) => Promise<MethodResult<M>>;

type Segments<S extends string> = S extends `${infer Head}.${infer Rest}` ? [CamelKey<Head>, ...Segments<Rest>] : [CamelKey<S>];
type Nest<Path extends string[], Leaf> = Path extends [infer Head extends string, ...infer Rest extends string[]] ? { [K in Head]: Nest<Rest, Leaf> } : Leaf;
type UnionToIntersection<U> = (U extends unknown ? (value: U) => void : never) extends (value: infer I) => void ? I : never;

/** One typed function per method, nested by the dotted name with camelCase segments: `sessions.create`, `turns.queue.list`, `sessions.branchFromMessage`. */
export type Operations = UnionToIntersection<{ [M in MethodName]: Nest<Segments<M>, ClientFn<M>> }[MethodName]>;

/** The client: the same type over REST and WebSocket and over a dispatch function. */
export type AgentClient = Operations & {
  /** Beside the generated `pluginData.*` functions: a typed door to one collection, `T` typing its records' `data`. */
  readonly pluginData: { collection<T = Record<string, unknown>>(plugin: string, name: string): PluginCollection<T> };
  /** Which transport this is. */
  readonly kind: "rest" | "local";
  /** Call a method by its dotted wire name (the generic door the typed functions are made of). */
  call<M extends MethodName>(method: M, ...args: Parameters<ClientFn<M>>): ReturnType<ClientFn<M>>;
  /** End every open subscription and close the socket. */
  close(): Promise<void>;
};
