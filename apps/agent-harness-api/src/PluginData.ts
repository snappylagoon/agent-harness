import { AiErrorCode } from "@agent-harness/core";
import { WireErrorCode } from "@agent-harness/protocol";
import type { PluginFileMeta } from "@agent-harness/plugin-data";
import type { PluginRecord } from "@agent-harness/sessions";

import type { Params } from "./Bindings";
import type { CallContext } from "./Context";
import { ApiError } from "./Errors";
import { parseAfter, wireEvent } from "./Streams";
import type { StreamItem } from "./Streams";

// The bindings of `plugin_data.*` (docs/PLUGIN_DATA.md, "Public API"): the host returns a stored record; the wire's envelope drops what
// is internal (tenant, plugin, collection, deletedAt) and keeps the plugin's own `data` as it is.

/** The record envelope of the wire: `data` is the plugin's JSON and is never case-mapped. */
export function recordView(row: PluginRecord): {
  readonly id: string;
  readonly version: number;
  readonly data: Record<string, unknown>;
  readonly createdAt: Date | null;
  readonly updatedAt: Date | null;
  readonly scopeKind: string;
  readonly scopeId: string;
} {
  return { id: row.id, version: row.version, data: row.data, createdAt: row.createdAt, updatedAt: row.updatedAt, scopeKind: row.scopeKind, scopeId: row.scopeId };
}

/** A page of records; the cursor is the service's (`after`). */
export function recordPage(page: { readonly rows: readonly PluginRecord[]; readonly nextCursor: string | null }): { readonly items: ReturnType<typeof recordView>[]; readonly nextCursor: string | null } {
  return { items: page.rows.map(recordView), nextCursor: page.nextCursor };
}

/** A batch result: a record, or `{ deleted }` for a delete. */
export function batchView(results: readonly (PluginRecord | boolean)[]): { readonly results: (ReturnType<typeof recordView> | { readonly deleted: boolean })[] } {
  return { results: results.map((one) => (typeof one === "boolean" ? { deleted: one } : recordView(one))) };
}

/** The metadata of a stored file. */
export function fileMetaView(meta: PluginFileMeta): PluginFileMeta {
  return { recordId: meta.recordId, field: meta.field, sha256: meta.sha256, bytes: meta.bytes, mediaType: meta.mediaType, name: meta.name };
}

/** The hits of a search, the closest first, each with its record. */
export function hitPage(hits: readonly { readonly id: string; readonly score: number; readonly record: PluginRecord }[]): { readonly items: { readonly id: string; readonly score: number; readonly record: ReturnType<typeof recordView> }[] } {
  return { items: hits.map((hit) => ({ id: hit.id, score: hit.score, record: recordView(hit.record) })) };
}

/** `plugin_data.list`'s `filter` and `order` arrive as JSON text (a URL query); a bad text is `invalid_params`. */
export function jsonParam(name: string, text: string | undefined): unknown {
  if (text === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(WireErrorCode.InvalidParams, `${name} must be JSON text`, { param: name });
  }
}

const SUBSCRIBE = "plugin_data.subscribe";

/**
 * `plugin_data.subscribe`: the change events of a collection. The host does the work (access, replay, live, filter); this maps each item to
 * the wire (`before` and `after` are already null for `include: ids`). The cursor is the event's seq; a gap marker carries the head.
 */
export async function* subscribePluginData(c: CallContext, p: Params): AsyncGenerator<StreamItem, void, undefined> {
  const after = parseAfter(p["after"], { zero: true });
  const items = c.host.pluginDataSubscribe({
    caller: c.caller.caller,
    plugin: p["plugin"] as string,
    collection: p["collection"] as string,
    scopeKind: p["scopeKind"] as string | undefined,
    scopeId: p["scopeId"] as string | undefined,
    ops: p["ops"] as string[] | undefined,
    include: p["include"] as "ids" | "full" | undefined,
    filter: p["filter"],
    after,
    signal: c.signal,
  });
  for await (const item of items) {
    const wire = wireEvent(SUBSCRIBE, item.event);
    if (wire !== null) {
      yield { cursor: item.cursor, event: wire };
    }
  }
}

/** The binding a client sent, in the spelling `parseReactionBinding` reads (snake_case; the action is verbatim on the wire already); an unset field is left out. */
export function reactionInput(p: Params): Record<string, unknown> {
  const input = {
    plugin: p["plugin"],
    collection: p["collection"],
    ops: p["ops"],
    filter: p["filter"],
    scope_kind: p["scopeKind"],
    scope_id: p["scopeId"],
    enabled: p["enabled"],
    max_attempts: p["maxAttempts"],
    backoff_seconds: p["backoffSeconds"],
    action: p["action"],
  };
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

/** A reaction of another collection is `reaction_not_found` here: the id is not a way to reach past the path. */
export function reactionOf(found: { readonly reaction: { readonly id: string; readonly plugin: string; readonly collection: string } }, p: Params): typeof found {
  if (found.reaction.plugin !== p["plugin"] || found.reaction.collection !== p["collection"]) {
    throw ApiError.fromBody({ code: AiErrorCode.ReactionNotFound, message: `no reaction '${found.reaction.id}' on ${String(p["plugin"])}/${String(p["collection"])}`, details: null });
  }
  return found;
}
