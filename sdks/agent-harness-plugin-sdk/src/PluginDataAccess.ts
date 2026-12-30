// Structural data seam only: the coordinator supplies the enforcing host accessor.
import type { Context } from "@agent-harness/kernel";
import type { PluginCollectionManifest } from "@agent-harness/core";
import type { PluginRecord } from "@agent-harness/sessions";

export type PluginScope = { readonly kind: string; readonly id: string };
export type PluginCause = {
  readonly causedBy?: Record<string, unknown>;
  readonly correlationId?: string;
  readonly depth?: number;
};
export type PluginWriteOptions = { readonly scope: PluginScope; readonly cause?: PluginCause };
export type PluginUpdateOptions = PluginWriteOptions & { readonly expectedVersion?: number; readonly merge?: boolean };
export type PluginListOptions = {
  readonly scopes: readonly PluginScope[];
  readonly filter?: unknown;
  readonly order?: unknown;
  readonly limit?: number;
  readonly after?: string;
};
export type PluginListPage = { readonly rows: readonly PluginRecord[]; readonly nextCursor: string | null };
export type PluginBatchOp =
  | { readonly op: "create"; readonly scope: PluginScope; readonly data: Record<string, unknown>; readonly id?: string }
  | { readonly op: "update"; readonly scope: PluginScope; readonly id: string; readonly data: Record<string, unknown>; readonly expectedVersion?: number; readonly merge?: boolean }
  | { readonly op: "upsert"; readonly scope: PluginScope; readonly id: string; readonly data: Record<string, unknown> }
  | { readonly op: "delete"; readonly scope: PluginScope; readonly id: string };

/** The collection operations consumed by authored plugins; no implementation. */
export interface PluginCollection {
  readonly plugin: string;
  readonly manifest: PluginCollectionManifest;
  readonly name: string;
  get(id: string, scopes: readonly PluginScope[]): Promise<PluginRecord | null>;
  list(options: PluginListOptions): Promise<PluginListPage>;
  count(scopes: readonly PluginScope[], filter?: unknown): Promise<number>;
  create(data: Record<string, unknown>, options: PluginWriteOptions & { readonly id?: string }): Promise<PluginRecord>;
  update(id: string, data: Record<string, unknown>, options: PluginUpdateOptions): Promise<PluginRecord>;
  upsert(id: string, data: Record<string, unknown>, options: PluginWriteOptions): Promise<PluginRecord>;
  delete(id: string, options: PluginWriteOptions): Promise<boolean>;
  batch(ops: readonly PluginBatchOp[], cause?: PluginCause): Promise<readonly (PluginRecord | boolean)[]>;
  transaction<T>(work: (handle: PluginCollection) => Promise<T>): Promise<T>;
}

export interface PluginDataAccess {
  collection(plugin: string, manifest: unknown): Promise<PluginCollection>;
  disable(plugin: string, collection: string): Promise<void>;
}
export type PluginDataAccessor = (ctx: Context) => PluginDataAccess;
let accessor: PluginDataAccessor | undefined;

/** Configure once on host bootstrap, using the host's capability-aware dataOf. */
export function configurePluginDataAccess(dataOf: PluginDataAccessor): void {
  if (typeof dataOf !== "function") throw new TypeError("Plugin data accessor must be a function");
  accessor = dataOf;
}
export function dataOf(ctx: Context): PluginDataAccess {
  if (accessor === undefined) throw new Error("Plugin data access is not configured by the host");
  return accessor(ctx);
}
