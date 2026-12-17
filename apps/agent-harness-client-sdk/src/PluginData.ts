import type { AgentClient, CallOptions, MethodParams, MethodResult } from "./Types";

// A typed door to one collection of a plugin (docs/PLUGIN_DATA.md, "Public API"). It calls only the generated `pluginData.*` functions:
// no new transport. `T` types the record's `data`, which is the plugin's own JSON and is never case-mapped.

export type PluginRecord<T> = Omit<MethodResult<"plugin_data.get">, "data"> & { readonly data: T };
export type PluginPage<T> = { readonly items: readonly PluginRecord<T>[]; readonly nextCursor: string | null };
export type PluginBatchOp = MethodParams<"plugin_data.batch">["ops"][number];
export type PluginBatchResult<T> = { readonly results: readonly (PluginRecord<T> | { readonly deleted: boolean })[] };

/** Which scope a call names: `scopeKind` and `scopeId` of the collection's scopes. */
export type PluginScope = { readonly scopeKind?: string; readonly scopeId?: string };

export type PluginListOptions = PluginScope & {
  /** A structured filter: `{ field, op, value }`, `{ and: [...] }`, `{ or: [...] }`, `{ not: ... }`. */
  readonly filter?: Record<string, unknown>;
  /** `[{ field, dir }]`. */
  readonly order?: readonly { readonly field: string; readonly dir?: "asc" | "desc" }[];
  readonly limit?: number;
  readonly after?: string;
};

export interface PluginCollection<T> {
  /** The manifest: scopes, version, JSON Schema, fields. */
  schema(options?: CallOptions): Promise<MethodResult<"plugin_data.schema">>;
  get(id: string, scope?: PluginScope, options?: CallOptions): Promise<PluginRecord<T>>;
  /** One page. The filter and the order go as JSON strings of `plugin_data.list`. */
  list(options?: PluginListOptions, callOptions?: CallOptions): Promise<PluginPage<T>>;
  /** One page, the filter in the body of `plugin_data.query`. */
  query(options?: PluginListOptions, callOptions?: CallOptions): Promise<PluginPage<T>>;
  /** Every record the options select, page after page: it follows the cursor until there is none. */
  all(options?: PluginListOptions, callOptions?: CallOptions): AsyncIterableIterator<PluginRecord<T>>;
  create(data: T, options?: PluginScope & { readonly id?: string } & CallOptions): Promise<PluginRecord<T>>;
  /** `version` is the version you read: a stale one is `version_conflict`. `merge` merges the top-level keys. */
  update(id: string, patch: Partial<T> | T, options?: PluginScope & { readonly version?: number; readonly merge?: boolean } & CallOptions): Promise<PluginRecord<T>>;
  delete(id: string, scope?: PluginScope, options?: CallOptions): Promise<{ readonly deleted: boolean }>;
  /** Up to 100 writes in one transaction: all or none. */
  batch(ops: readonly PluginBatchOp[], options?: CallOptions): Promise<PluginBatchResult<T>>;
}

type Generated = AgentClient["pluginData"];

const scopeOf = (scope: PluginScope | undefined): PluginScope => ({
  ...(scope?.scopeKind === undefined ? {} : { scopeKind: scope.scopeKind }),
  ...(scope?.scopeId === undefined ? {} : { scopeId: scope.scopeId }),
});

/** The helper over the generated functions of `client.pluginData`. */
export function pluginCollection<T = Record<string, unknown>>(api: Generated, plugin: string, collection: string): PluginCollection<T> {
  const target = { plugin, collection };
  const paging = (o: PluginListOptions | undefined) => ({
    ...scopeOf(o),
    ...(o?.limit === undefined ? {} : { limit: o.limit }),
    ...(o?.after === undefined ? {} : { after: o.after }),
  });
  const query = (o: PluginListOptions | undefined, callOptions?: CallOptions) =>
    api.query({ ...target, ...paging(o), ...(o?.filter === undefined ? {} : { filter: o.filter }), ...(o?.order === undefined ? {} : { order: o.order }) }, callOptions) as unknown as Promise<PluginPage<T>>;
  return {
    schema: (callOptions) => api.schema(target, callOptions),
    get: (id, scope, callOptions) => api.get({ ...target, id, ...scopeOf(scope) }, callOptions) as unknown as Promise<PluginRecord<T>>,
    list: (o, callOptions) =>
      api.list({ ...target, ...paging(o), ...(o?.filter === undefined ? {} : { filter: JSON.stringify(o.filter) }), ...(o?.order === undefined ? {} : { order: JSON.stringify(o.order) }) }, callOptions) as unknown as Promise<PluginPage<T>>,
    query,
    async *all(o, callOptions) {
      let after = o?.after;
      do {
        const page = await query({ ...o, ...(after === undefined ? {} : { after }) }, callOptions);
        yield* page.items;
        after = page.nextCursor ?? undefined;
      } while (after !== undefined);
    },
    create: (data, o) => {
      const { id, scopeKind, scopeId, ...callOptions } = o ?? {};
      return api.create({ ...target, data: data as Record<string, unknown>, ...(id === undefined ? {} : { id }), ...scopeOf({ scopeKind, scopeId }) }, callOptions) as unknown as Promise<PluginRecord<T>>;
    },
    update: (id, patch, o) => {
      const { version, merge, scopeKind, scopeId, ...callOptions } = o ?? {};
      return api.update({ ...target, id, data: patch as Record<string, unknown>, ...(version === undefined ? {} : { version }), ...(merge === undefined ? {} : { merge }), ...scopeOf({ scopeKind, scopeId }) }, callOptions) as unknown as Promise<PluginRecord<T>>;
    },
    delete: (id, scope, callOptions) => api.delete({ ...target, id, ...scopeOf(scope) }, callOptions),
    batch: (ops, callOptions) => api.batch({ ...target, ops: [...ops] }, callOptions) as unknown as Promise<PluginBatchResult<T>>,
  };
}
