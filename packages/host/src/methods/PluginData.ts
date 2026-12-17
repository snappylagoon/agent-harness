import { AiErrorCode, PluginDataApi, PluginDataScope, parsePluginFilter } from "@agent-harness/core";
import type { AiCaller, PluginChangeEvent } from "@agent-harness/core";
import { pluginDataEventType } from "@agent-harness/event-bus";
import type { DataService, PluginBatchOp, PluginFileMeta, VectorQueryMode, PluginCollection, PluginCollectionSummary, PluginEventsPage, PluginScope } from "@agent-harness/plugin-data";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { ProjectAction, projectAllowed, withProjectPeople, type PluginRecord } from "@agent-harness/sessions";
import { SessionAction, SessionConflict } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { eventMatchesFilter } from "./PluginDataMatch";
import { canSessionDo } from "./SessionAccess";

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
      return session !== null && session !== undefined && (await canSessionDo(host, env, caller, session, write ? SessionAction.Run : SessionAction.View));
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

// ── files and vector search ──────────────────────────────────────────────────────────────────────────────────────────

export type PluginDataFileOpen = { readonly meta: PluginFileMeta; readonly stream: ReadableStream<Uint8Array> };

/** Stores the bytes of a file field of a record (the record's scope is the file's scope); the field's size and media-type rules are the service's. */
export async function hostPluginDataFilePut(
  host: PluginDataHost,
  input: Scoped & { readonly id: string; readonly field: string; readonly name?: string | undefined; readonly mediaType: string; readonly data: Uint8Array | ReadableStream<Uint8Array> },
): Promise<PluginFileMeta> {
  const handle = opened(host, input, true);
  const [scope] = await scopesOf(host, handle, input, true);
  return await handle.files.put(input.id, input.field, scope as PluginScope, { data: input.data, name: input.name ?? input.field, mediaType: input.mediaType });
}

/** The newest file of a field: a read with no scope named tries the later scope first (the rule of `get`). Always streamed by the API, also a private field. */
export async function hostPluginDataFileGet(host: PluginDataHost, input: Scoped & { readonly id: string; readonly field: string }): Promise<PluginDataFileOpen> {
  const handle = opened(host, input, false);
  for (const scope of [...(await scopesOf(host, handle, input, false))].reverse()) {
    const found = await handle.files.get(input.id, input.field, scope);
    if (found !== null) {
      return found;
    }
  }
  throw refuse(AiErrorCode.PluginDataNotFound, `no file in '${input.field}' of record '${input.id}' in '${input.plugin}/${input.collection}'`, { id: input.id, field: input.field });
}

export async function hostPluginDataFileDelete(host: PluginDataHost, input: Scoped & { readonly id: string; readonly field: string }): Promise<boolean> {
  const handle = opened(host, input, true);
  const [scope] = await scopesOf(host, handle, input, true);
  return (await handle.files.delete(input.id, input.field, scope as PluginScope)) > 0;
}

export type PluginDataSearchHit = { readonly id: string; readonly score: number; readonly record: PluginRecord };

/** The closest records first; a hit whose record is gone is left out. */
export async function hostPluginDataVectorSearch(
  host: PluginDataHost,
  input: Scoped & { readonly mode: VectorQueryMode; readonly text?: string | undefined; readonly vector?: readonly number[] | undefined; readonly limit?: number | undefined },
): Promise<readonly PluginDataSearchHit[]> {
  const handle = opened(host, input, false);
  const scopes = await scopesOf(host, handle, input, false);
  const found = await handle.search({
    scopes,
    mode: input.mode,
    ...(input.text === undefined ? {} : { text: input.text }),
    ...(input.vector === undefined ? {} : { vector: input.vector }),
    ...(input.limit === undefined ? {} : { k: input.limit }),
  });
  const out: PluginDataSearchHit[] = [];
  for (const hit of found.hits) {
    const record = found.rows.find((row) => row.id === hit.id && row.scopeKind === hit.scope.kind && row.scopeId === hit.scope.id);
    if (record !== undefined) {
      out.push({ id: hit.id, score: hit.score, record });
    }
  }
  return out;
}

// ── the change stream (`plugin_data.subscribe`) ─────────────────────────────────────────────────────────────────────

/** One notification of the stream: the change event (the record data stripped for `ids`), or a gap marker; `cursor` is the event's seq. */
export type PluginDataStreamItem = {
  readonly cursor: string;
  readonly event: PluginChangeEvent | { readonly kind: "gap"; readonly floor: number; readonly head: number };
};

export type PluginDataSubscribeInput = Scoped & {
  readonly ops?: readonly string[] | undefined;
  readonly include?: "ids" | "full" | undefined;
  readonly filter?: unknown;
  readonly after?: number | undefined;
  readonly signal?: AbortSignal | undefined;
};

const REPLAY_PAGE = 200;

/**
 * The change events of a collection: from `after` (a gap marker first when that is older than the log keeps), then live through the bus
 * wake. Refusals (a closed collection, a scope the caller may not read, a bad filter) are thrown before the first item. Each live event
 * is read by the seq its wake names and shown to the subscriber only when the wake passes `mayReceive` for that caller. One event that
 * cannot be read or does not fit is skipped, never ends the stream. Without `after` it is live from the current head of the collection.
 */
export async function* hostPluginDataSubscribe(
  host: PluginDataHost & Pick<IHost, "events" | "bus">,
  input: PluginDataSubscribeInput,
): AsyncGenerator<PluginDataStreamItem, void, undefined> {
  const handle = opened(host, input, false);
  const scopes = await scopesOf(host, handle, input, false);
  const parsed = input.filter === undefined ? undefined : parsePluginFilter(input.filter, handle.manifest);
  if (parsed !== undefined && !parsed.ok) {
    throw refuse(AiErrorCode.InvalidInput, `invalid filter: ${parsed.errors.map((error) => `${error.path === "" ? "(root)" : error.path}: ${error.message}`).join("; ")}`, { errors: parsed.errors });
  }
  const filter = parsed?.ok === true ? parsed.value : undefined;
  const ops = input.ops === undefined || input.ops.length === 0 ? undefined : new Set(input.ops);
  const stripped = input.include !== "full";

  const item = (event: PluginChangeEvent): PluginDataStreamItem | null => {
    if (!scopes.some((scope) => scope.kind === event.scope_kind && scope.id === event.scope_id)) {
      return null;
    }
    if (ops !== undefined && !ops.has(event.op)) {
      return null;
    }
    if (filter !== undefined && !eventMatchesFilter(filter, event)) {
      return null;
    }
    return { cursor: String(event.seq), event: stripped ? { ...event, before: null, after: null } : event };
  };

  // the collection head first, then the bus head: an event written between the two is pulled by the replay below, and the live part skips what the replay sent
  let cursor = input.after ?? (await handle.events({ afterSeq: 0, limit: 1 })).head;
  const busHead = await (await host.bus()).head();

  /** Pulls the stored events after `cursor` until caught up (a gap marker when `cursor` is older than the log keeps). */
  async function* pull(): AsyncGenerator<PluginDataStreamItem, void, undefined> {
    for (;;) {
      if (input.signal?.aborted === true) {
        return;
      }
      let page: PluginEventsPage;
      try {
        page = await handle.events({ afterSeq: cursor, limit: REPLAY_PAGE });
      } catch (error) {
        if (!(error instanceof SessionConflict) || error.code !== AiErrorCode.CursorExpired) {
          throw error;
        }
        const floor = Number(error.detail?.["first_seq"] ?? 0);
        const head = (await handle.events({ afterSeq: 0, limit: 1 })).head;
        yield { cursor: String(head), event: { kind: "gap", floor, head } };
        cursor = Math.max(floor - 1, 0);
        continue;
      }
      for (const event of page.events) {
        cursor = event.seq;
        const shown = item(event);
        if (shown !== null) {
          yield shown;
        }
      }
      if (page.events.length < REPLAY_PAGE) {
        break;
      }
    }
  }
  yield* pull();

  const types = [pluginDataEventType(input.plugin, input.collection, "*")];
  for await (const wake of host.events({ caller: input.caller, types, after: busHead, ...(input.signal === undefined ? {} : { signal: input.signal }) })) {
    if (input.signal?.aborted === true) {
      return;
    }
    if ("kind" in wake) {
      // the bus lost wakes: the stored events are the truth, pull them again
      yield* pull();
      continue;
    }
    const seq = wake.data["seq"];
    if (typeof seq !== "number" || seq <= cursor) {
      continue;
    }
    const row = await handle.events({ afterSeq: seq - 1, limit: 1 }).then((one) => one.events[0], () => undefined);
    if (row === undefined || row.seq !== seq) {
      continue;
    }
    cursor = seq;
    const shown = item(row);
    if (shown !== null) {
      yield shown;
    }
  }
}
