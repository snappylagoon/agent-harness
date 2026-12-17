import { AiErrorCode, PluginDataApi, PluginDataScope } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import type { DataService, PluginBatchOp, PluginCollection, PluginCollectionSummary, PluginScope } from "@agent-harness/plugin-data";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { ProjectAction, projectAllowed, withProjectPeople } from "@agent-harness/sessions/Access";
import { SessionConflict } from "@agent-harness/sessions/Errors";
import type { PluginRecord } from "@agent-harness/sessions";

import type { IHost } from "../Host";

/**
 * The host's methods of plugin data for the public API (docs/PLUGIN_DATA.md, "Public API"). They call the SAME `PluginCollection`
 * service plugin code calls, with the scope the caller may name: no behaviour of its own except the two doors in front of it. A collection is
 * on the API only when its manifest says `api` and the user allowed it (`apiAllow`); a closed one is `plugin_data_not_found`, as if it
 * did not exist. The scopes: `user` is the caller, `global` is the host, `project` and `session` go through the access policy.
 */

type PluginDataHost = Pick<IHost, "kernel" | "tenant" | "withEnv">;
type Caller = { readonly caller: AiCaller };
type Named = Caller & { readonly plugin: string; readonly collection: string };
/** Where a record lives, as the caller names it (both left out: see `scopesOf`). */
type Scoped = Named & { readonly scopeKind?: string | undefined; readonly scopeId?: string | undefined };

export type PluginDataSchemaView = PluginCollectionSummary & {
  readonly schema: Readonly<Record<string, unknown>>;
  readonly fields: Readonly<Record<string, unknown>> | undefined;
};

export type PluginDataBatchOpInput = {
  readonly op: "create" | "update" | "upsert" | "delete";
  readonly id?: string | undefined;
  readonly data?: Record<string, unknown> | undefined;
  readonly version?: number | undefined;
  readonly merge?: boolean | undefined;
  readonly scopeKind?: string | undefined;
  readonly scopeId?: string | undefined;
};

const refuse = (code: string, message: string, detail: Readonly<Record<string, unknown>> = {}): SessionConflict => new SessionConflict(code, message, detail);

const notFound = (plugin: string, collection: string): SessionConflict =>
  refuse(AiErrorCode.PluginDataNotFound, `no collection '${plugin}/${collection}' on the API`, { plugin, collection });

/** `ctx.data`, or none when no `data` plugin is mounted. */
function serviceOf(host: PluginDataHost): DataService | undefined {
  return (host.kernel.root as unknown as { get(key: string): unknown }).get("data") as DataService | undefined;
}

/** The handle of a collection the API serves, at the level the call needs (`write` needs `read_write`). */
function opened(host: PluginDataHost, input: Named, write: boolean): PluginCollection {
  const data = serviceOf(host);
  const handle = data?.find(input.plugin, input.collection);
  const level = data?.apiLevel(input.plugin, input.collection) ?? PluginDataApi.None;
  if (handle === undefined || level === PluginDataApi.None) {
    throw notFound(input.plugin, input.collection);
  }
  if (write && level !== PluginDataApi.ReadWrite) {
    throw refuse(AiErrorCode.ForbiddenScope, `the collection '${input.plugin}/${input.collection}' is read-only on the API`, { plugin: input.plugin, collection: input.collection });
  }
  return handle;
}

/** The id a scope kind stands for when the caller names none, or `undefined` when the kind needs one. */
function defaultId(kind: string, caller: AiCaller): string | undefined {
  if (kind === PluginDataScope.User) {
    return caller.id;
  }
  return kind === PluginDataScope.Global ? PluginDataScope.Global : undefined;
}

/** Whether the caller may use the scope `kind`/`id` (a read or a write): `user` is the caller, `project` and `session` ask the access policy. */
async function mayUse(host: PluginDataHost, caller: AiCaller, scope: PluginScope, write: boolean): Promise<boolean> {
  if (scope.kind === PluginDataScope.User) {
    return scope.id === caller.id;
  }
  if (scope.kind === PluginDataScope.Global) {
    return scope.id === PluginDataScope.Global;
  }
  const access = liveAccess(host.kernel.root);
  return await host.withEnv(async (env) => {
    if (scope.kind === PluginDataScope.Project) {
      const project = await env.uow.projects.get(host.tenant, scope.id);
      if (project === null) {
        return false;
      }
      const people = await env.uow.projectPeople.list(project.id);
      const policy = withProjectPeople(access, people, host.tenant);
      return projectAllowed(policy, caller, project, write ? ProjectAction.Admin : ProjectAction.View);
    }
    if (scope.kind === PluginDataScope.Session) {
      const session = await env.uow.sessions.get(scope.id);
      return session !== null && session !== undefined && (write ? await access.canRun(caller, session) : await access.canView(caller, session));
    }
    return false;
  });
}

/**
 * The scopes of a call, in order of rising priority. A kind named is used (its id is the caller's, `global`, or the one named); with none
 * named a read takes every scope of the collection that needs no id, and a write takes the first scope of the manifest.
 */
async function scopesOf(host: PluginDataHost, handle: PluginCollection, input: Scoped, write: boolean): Promise<PluginScope[]> {
  const named = input.scopeKind !== undefined;
  const kinds = named ? [input.scopeKind as string] : write ? [handle.manifest.scopes[0] as string] : [...handle.manifest.scopes];
  const out: PluginScope[] = [];
  for (const kind of kinds) {
    const id = input.scopeId ?? defaultId(kind, input.caller);
    if (id === undefined) {
      if (named || write) {
        throw refuse(AiErrorCode.InvalidInput, `the scope '${kind}' needs a scope_id`, { scope: kind });
      }
      continue;
    }
    const scope = { kind, id };
    if (!handle.manifest.scopes.includes(kind)) {
      throw refuse(AiErrorCode.InvalidInput, `the scope '${kind}' is not one of ${JSON.stringify(handle.manifest.scopes)}`, { scope: kind });
    }
    if (!(await mayUse(host, input.caller, scope, write))) {
      if (named || write) {
        throw refuse(AiErrorCode.ForbiddenScope, `you may not ${write ? "write" : "read"} the scope '${kind}' of '${id}'`, { scope: kind, id });
      }
      continue;
    }
    out.push(scope);
  }
  if (out.length === 0) {
    throw refuse(AiErrorCode.InvalidInput, "name a scope_kind (and a scope_id) the caller may read", { scopes: handle.manifest.scopes });
  }
  return out;
}

export function hostPluginDataCollections(host: PluginDataHost, input: Caller & { readonly plugin?: string | undefined }): readonly PluginCollectionSummary[] {
  return (serviceOf(host)?.collections(input.plugin) ?? []).filter((one) => one.apiLevel !== PluginDataApi.None);
}

export function hostPluginDataSchema(host: PluginDataHost, input: Named): PluginDataSchemaView {
  const handle = opened(host, input, false);
  const summary = (serviceOf(host) as DataService).collections(input.plugin).find((one) => one.name === input.collection) as PluginCollectionSummary;
  return { ...summary, schema: handle.manifest.schema, fields: handle.manifest.fields };
}

export async function hostPluginDataList(
  host: PluginDataHost,
  input: Scoped & { readonly filter?: unknown; readonly order?: unknown; readonly limit?: number | undefined; readonly after?: string | undefined },
): Promise<{ readonly rows: readonly PluginRecord[]; readonly nextCursor: string | null }> {
  const handle = opened(host, input, false);
  const scopes = await scopesOf(host, handle, input, false);
  return await handle.list({
    scopes,
    ...(input.filter === undefined ? {} : { filter: input.filter }),
    ...(input.order === undefined ? {} : { order: input.order }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.after === undefined ? {} : { after: input.after }),
  });
}

export async function hostPluginDataGet(host: PluginDataHost, input: Scoped & { readonly id: string }): Promise<PluginRecord> {
  const handle = opened(host, input, false);
  const row = await handle.get(input.id, await scopesOf(host, handle, input, false));
  if (row === null) {
    throw refuse(AiErrorCode.PluginDataNotFound, `no record '${input.id}' in '${input.plugin}/${input.collection}'`, { id: input.id });
  }
  return row;
}

export async function hostPluginDataCreate(host: PluginDataHost, input: Scoped & { readonly data: Record<string, unknown>; readonly id?: string | undefined }): Promise<PluginRecord> {
  const handle = opened(host, input, true);
  const [scope] = await scopesOf(host, handle, input, true);
  return await handle.create(input.data, { scope: scope as PluginScope, ...(input.id === undefined ? {} : { id: input.id }) });
}

export async function hostPluginDataUpdate(
  host: PluginDataHost,
  input: Scoped & { readonly id: string; readonly data: Record<string, unknown>; readonly version?: number | undefined; readonly merge?: boolean | undefined },
): Promise<PluginRecord> {
  const handle = opened(host, input, true);
  const [scope] = await scopesOf(host, handle, input, true);
  return await handle.update(input.id, input.data, {
    scope: scope as PluginScope,
    ...(input.version === undefined ? {} : { expectedVersion: input.version }),
    ...(input.merge === undefined ? {} : { merge: input.merge }),
  });
}

export async function hostPluginDataDelete(host: PluginDataHost, input: Scoped & { readonly id: string }): Promise<boolean> {
  const handle = opened(host, input, true);
  const [scope] = await scopesOf(host, handle, input, true);
  return await handle.delete(input.id, { scope: scope as PluginScope });
}

/** One transaction: each operation may name its own scope; `delete` answers a boolean, the others the record. */
export async function hostPluginDataBatch(host: PluginDataHost, input: Named & { readonly ops: readonly PluginDataBatchOpInput[] }): Promise<readonly (PluginRecord | boolean)[]> {
  const handle = opened(host, input, true);
  const ops: PluginBatchOp[] = [];
  for (const one of input.ops) {
    const [scope] = await scopesOf(host, handle, { ...input, scopeKind: one.scopeKind, scopeId: one.scopeId }, true);
    const at = scope as PluginScope;
    const need = (): { readonly id: string } => {
      if (one.id === undefined) {
        throw refuse(AiErrorCode.InvalidInput, `a ${one.op} needs an id`);
      }
      return { id: one.id };
    };
    const body = (): Record<string, unknown> => {
      if (one.data === undefined) {
        throw refuse(AiErrorCode.InvalidInput, `a ${one.op} needs data`);
      }
      return one.data;
    };
    switch (one.op) {
      case "create":
        ops.push({ op: "create", scope: at, data: body(), ...(one.id === undefined ? {} : { id: one.id }) });
        break;
      case "update":
        ops.push({ op: "update", scope: at, ...need(), data: body(), ...(one.version === undefined ? {} : { expectedVersion: one.version }), ...(one.merge === undefined ? {} : { merge: one.merge }) });
        break;
      case "upsert":
        ops.push({ op: "upsert", scope: at, ...need(), data: body() });
        break;
      case "delete":
        ops.push({ op: "delete", scope: at, ...need() });
        break;
    }
  }
  return await handle.batch(ops);
}
