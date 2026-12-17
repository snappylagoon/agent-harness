import { WireErrorCode } from "@agent-harness/protocol";
import type { PluginRecord } from "@agent-harness/sessions";

import { ApiError } from "./Errors";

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
