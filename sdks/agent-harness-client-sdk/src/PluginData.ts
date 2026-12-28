import type { AgentClient, CallOptions, FileDownload, MethodParams, MethodResult, UploadBody } from "./Types";


export type PluginRecord<T> = Omit<MethodResult<"plugin_data.get">, "data"> & { readonly data: T };
export type PluginPage<T> = { readonly items: readonly PluginRecord<T>[]; readonly nextCursor: string | null };
export type PluginBatchOp = MethodParams<"plugin_data.batch">["ops"][number];
export type PluginBatchResult<T> = { readonly results: readonly (PluginRecord<T> | { readonly deleted: boolean })[] };

export type PluginScope = { readonly scopeKind?: string; readonly scopeId?: string };

export type PluginListOptions = PluginScope & {
  readonly filter?: Record<string, unknown>;
  readonly order?: readonly { readonly field: string; readonly dir?: "asc" | "desc" }[];
  readonly limit?: number;
  readonly after?: string;
};

export type PluginFileMeta = MethodResult<"plugin_data.files.put">;
export type PluginSearchOptions = PluginScope & {
  readonly mode?: MethodParams<"plugin_data.vector_search">["mode"];
  readonly text?: string;
  readonly vector?: readonly number[];
  readonly limit?: number;
};
export type PluginSearchResult<T> = { readonly items: readonly { readonly id: string; readonly score: number; readonly record: PluginRecord<T> }[] };

export interface PluginCollection<T> {
  schema(options?: CallOptions): Promise<MethodResult<"plugin_data.schema">>;
  get(id: string, scope?: PluginScope, options?: CallOptions): Promise<PluginRecord<T>>;
  list(options?: PluginListOptions, callOptions?: CallOptions): Promise<PluginPage<T>>;
  query(options?: PluginListOptions, callOptions?: CallOptions): Promise<PluginPage<T>>;
  all(options?: PluginListOptions, callOptions?: CallOptions): AsyncIterableIterator<PluginRecord<T>>;
  create(data: T, options?: PluginScope & { readonly id?: string } & CallOptions): Promise<PluginRecord<T>>;
  update(id: string, patch: Partial<T> | T, options?: PluginScope & { readonly version?: number; readonly merge?: boolean } & CallOptions): Promise<PluginRecord<T>>;
  delete(id: string, scope?: PluginScope, options?: CallOptions): Promise<{ readonly deleted: boolean }>;
  batch(ops: readonly PluginBatchOp[], options?: CallOptions): Promise<PluginBatchResult<T>>;
  putFile(id: string, field: string, bytes: UploadBody, options?: PluginScope & { readonly name?: string; readonly mediaType?: string } & CallOptions): Promise<PluginFileMeta>;
  getFile(id: string, field: string, options?: PluginScope & CallOptions): Promise<FileDownload>;
  deleteFile(id: string, field: string, scope?: PluginScope, options?: CallOptions): Promise<{ readonly deleted: boolean }>;
  search(options: PluginSearchOptions, callOptions?: CallOptions): Promise<PluginSearchResult<T>>;
}

type Generated = AgentClient["pluginData"];

const scopeOf = (scope: PluginScope | undefined): PluginScope => ({
  ...(scope?.scopeKind === undefined ? {} : { scopeKind: scope.scopeKind }),
  ...(scope?.scopeId === undefined ? {} : { scopeId: scope.scopeId }),
});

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
    putFile: (id, field, bytes, o) => {
      const { name, mediaType, scopeKind, scopeId, ...callOptions } = o ?? {};
      return api.files.put({ ...target, id, field, ...(name === undefined ? {} : { name }), ...scopeOf({ scopeKind, scopeId }) }, bytes, { ...callOptions, ...(mediaType === undefined ? {} : { contentType: mediaType }) });
    },
    getFile: (id, field, o) => {
      const { scopeKind, scopeId, ...callOptions } = o ?? {};
      return api.files.get({ ...target, id, field, ...scopeOf({ scopeKind, scopeId }) }, callOptions);
    },
    deleteFile: (id, field, scope, callOptions) => api.files.delete({ ...target, id, field, ...scopeOf(scope) }, callOptions),
    search: (o, callOptions) => {
      const { mode, text, vector, limit, scopeKind, scopeId } = o;
      return api.vectorSearch({ ...target, ...(mode === undefined ? {} : { mode }), ...(text === undefined ? {} : { text }), ...(vector === undefined ? {} : { vector: [...vector] }), ...(limit === undefined ? {} : { limit }), ...scopeOf({ scopeKind, scopeId }) }, callOptions) as unknown as Promise<PluginSearchResult<T>>;
    },
  };
}
