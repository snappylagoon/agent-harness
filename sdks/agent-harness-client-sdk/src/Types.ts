import type { MethodName, Methods } from "@agent-harness/protocol/transport";
import type { z } from "zod";

import type { PluginCollection } from "./PluginData";


export type CamelKey<S extends string> = S extends `${infer Head}_${infer Letter}${infer Rest}` ? `${Head}${Uppercase<Letter>}${CamelKey<Rest>}` : S;

export type Camelize<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly unknown[]
    ? { [K in keyof T]: Camelize<T[K]> }
    : T extends object
      ? { [K in keyof T as K extends string ? CamelKey<K> : K]: Camelize<T[K]> }
      : T;

export type LocalCaller = Readonly<Record<string, unknown>>;

export type CallOptions = {
  readonly signal?: AbortSignal;
  readonly idempotencyKey?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly range?: string;
  readonly onReconnected?: (info: { readonly head: number | null }) => void;
  readonly maxQueue?: number;
  readonly caller?: LocalCaller;
};

export type UploadBody = Blob | Uint8Array | ArrayBuffer | string | ReadableStream<Uint8Array>;

export type UploadOptions = CallOptions & {
  readonly contentType?: string;
};

export type FileDownload = {
  readonly status: number;
  readonly contentType: string | null;
  readonly contentLength: number | null;
  readonly contentRange: string | null;
  readonly body: ReadableStream<Uint8Array>;
  bytes(): Promise<Uint8Array>;
  blob(): Promise<Blob>;
  text(): Promise<string>;
};

export type RawNotification = { readonly cursor: string; readonly event: unknown };

export interface EventStream<E> extends AsyncIterableIterator<E> {
  readonly cursor: string | null;
  close(): Promise<void>;
}

type MethodOf<M extends MethodName> = Methods[M];
type ParamsOf<M extends MethodName> = Camelize<z.input<MethodOf<M>["params"]>>;

export type MethodParams<M extends MethodName> = ParamsOf<M>;
export type MethodResult<M extends MethodName> = Camelize<z.output<MethodOf<M>["result"]>>;
export type StorageInventorySummary = MethodResult<"config.storage_inventory">;
export type StorageInventorySource = NonNullable<StorageInventorySummary["sources"]>[number];
export type StorageInventoryCategory = StorageInventorySummary["categories"][number];
export type VersionSummary = MethodResult<"versions.list">["items"][number];
export type VersionKey = MethodResult<"versions.keys">["items"][number];
export type VersionDocument = MethodResult<"versions.get">;
export type AutomationScriptDocument = MethodResult<"automation.scripts.get">;
export type AutomationScriptSummary = MethodResult<"automation.scripts.list">["items"][number];
export type AutomationRun = MethodResult<"automation.runs.get">;
export type AutomationGrant = MethodResult<"automation.grants.get">;
export type AutomationArtifact = MethodResult<"automation.artifacts.list">["items"][number];
export type VersionDiff = MethodResult<"versions.diff">;
export type SessionListItem = MethodResult<"sessions.list">["items"][number];
export type MethodEvent<M extends MethodName> = MethodOf<M> extends { readonly stream: { readonly event: infer E extends z.ZodType } }
  ? Camelize<z.output<E>>
  : never;

type Args<M extends MethodName, Options> = {} extends ParamsOf<M> ? [params?: ParamsOf<M>, options?: Options] : [params: ParamsOf<M>, options?: Options];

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

export type Operations = UnionToIntersection<{ [M in MethodName]: Nest<Segments<M>, ClientFn<M>> }[MethodName]>;

export type AgentClient = Operations & {
  readonly pluginData: { collection<T = Record<string, unknown>>(plugin: string, name: string): PluginCollection<T> };
  readonly kind: "rest" | "local";
  getStorageInventory(options?: CallOptions): Promise<StorageInventorySummary>;
  call<M extends MethodName>(method: M, ...args: Parameters<ClientFn<M>>): ReturnType<ClientFn<M>>;
  close(): Promise<void>;
};
