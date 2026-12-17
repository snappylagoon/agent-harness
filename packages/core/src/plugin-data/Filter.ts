/**
 * The plugin data filter language (docs/PLUGIN_DATA.md, "Filter and query"): plain JSON, so it also travels over the wire.
 * A leaf is `{ field, op, value }`; `and`, `or` and `not` combine nodes. Only declared fields (and the built-ins) may be named.
 * `parsePluginFilter` and `parsePluginOrder` never throw: they return the typed form the storage compiles, or the errors.
 */

import type { PluginCollectionManifest } from "./Manifest";
import { PluginDataFieldType } from "./Names";

export const PluginDataFilterOp = {
  Eq: "eq",
  Ne: "ne",
  Lt: "lt",
  Lte: "lte",
  Gt: "gt",
  Gte: "gte",
  In: "in",
  Prefix: "prefix",
  Exists: "exists",
} as const;
export type PluginDataFilterOp = (typeof PluginDataFilterOp)[keyof typeof PluginDataFilterOp];

/** The combinator keys of a node. */
export const PluginDataFilterCombinator = { And: "and", Or: "or", Not: "not" } as const;

export const PluginDataOrderDirection = { Asc: "asc", Desc: "desc" } as const;
export type PluginDataOrderDirection = (typeof PluginDataOrderDirection)[keyof typeof PluginDataOrderDirection];

/** The fields every record has, with the type their values are compared as (the times are epoch milliseconds). */
export const PLUGIN_DATA_BUILTIN_FIELDS = {
  id: PluginDataFieldType.Text,
  version: PluginDataFieldType.Int,
  created_at: PluginDataFieldType.Int,
  updated_at: PluginDataFieldType.Int,
} as const;

export const PLUGIN_DATA_FILTER_LIMITS = { maxDepth: 8, maxNodes: 64, maxInList: 100, maxOrderFields: 4 } as const;

export type PluginDataScalar = string | number | boolean;

/** A parsed leaf: `type` is the declared type of `field`, so the storage can compare it without the manifest. */
export type PluginDataFilterLeaf = {
  readonly field: string;
  readonly op: PluginDataFilterOp;
  readonly type: PluginDataFieldType;
  readonly value?: PluginDataScalar | readonly PluginDataScalar[];
};
export type PluginDataFilter =
  | PluginDataFilterLeaf
  | { readonly and: readonly PluginDataFilter[] }
  | { readonly or: readonly PluginDataFilter[] }
  | { readonly not: PluginDataFilter };

export type PluginDataOrder = { readonly field: string; readonly dir: PluginDataOrderDirection; readonly type: PluginDataFieldType };

export type PluginDataFilterError = { readonly path: string; readonly message: string };
export type PluginDataFilterParse<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly errors: readonly PluginDataFilterError[] };

const FILTERABLE: ReadonlySet<string> = new Set([
  PluginDataFieldType.Text,
  PluginDataFieldType.Int,
  PluginDataFieldType.Real,
  PluginDataFieldType.Bool,
  PluginDataFieldType.Time,
]);
const RANGE_OPS: ReadonlySet<string> = new Set([PluginDataFilterOp.Lt, PluginDataFilterOp.Lte, PluginDataFilterOp.Gt, PluginDataFilterOp.Gte]);
const OPS: ReadonlySet<string> = new Set(Object.values(PluginDataFilterOp));

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The type a field is compared as, or null when it is not filterable (undeclared, or json, vector, file). */
export function pluginFieldType(manifest: Pick<PluginCollectionManifest, "fields">, field: string): PluginDataFieldType | null {
  if (Object.hasOwn(PLUGIN_DATA_BUILTIN_FIELDS, field)) {
    return PLUGIN_DATA_BUILTIN_FIELDS[field as keyof typeof PLUGIN_DATA_BUILTIN_FIELDS];
  }
  const declared = manifest.fields !== undefined && Object.hasOwn(manifest.fields, field) ? manifest.fields[field] : undefined;
  return declared !== undefined && FILTERABLE.has(declared.type) ? declared.type : null;
}

function valueFits(type: PluginDataFieldType, value: unknown): value is PluginDataScalar {
  switch (type) {
    case PluginDataFieldType.Int:
      return typeof value === "number" && Number.isInteger(value);
    case PluginDataFieldType.Real:
      return typeof value === "number" && Number.isFinite(value);
    case PluginDataFieldType.Bool:
      return typeof value === "boolean";
    default:
      return typeof value === "string";
  }
}

export function parsePluginFilter(raw: unknown, manifest: Pick<PluginCollectionManifest, "fields">): PluginDataFilterParse<PluginDataFilter> {
  const errors: PluginDataFilterError[] = [];
  let nodes = 0;
  const fail = (path: string, message: string): null => {
    errors.push({ path, message });
    return null;
  };
  const leaf = (node: Record<string, unknown>, path: string): PluginDataFilter | null => {
    const { field, op, value } = node;
    if (typeof field !== "string") {
      return fail(`${path}.field`, "field must be a string");
    }
    const type = pluginFieldType(manifest, field);
    if (type === null) {
      return fail(`${path}.field`, `field '${field}' is not declared or not filterable`);
    }
    if (typeof op !== "string" || !OPS.has(op)) {
      return fail(`${path}.op`, `op must be one of ${[...OPS].join(", ")}`);
    }
    const kind = op as PluginDataFilterOp;
    if (kind === PluginDataFilterOp.Exists) {
      return { field, op: kind, type };
    }
    if (kind === PluginDataFilterOp.In) {
      if (!Array.isArray(value) || value.length === 0 || value.length > PLUGIN_DATA_FILTER_LIMITS.maxInList) {
        return fail(`${path}.value`, `in needs a list of 1 to ${PLUGIN_DATA_FILTER_LIMITS.maxInList} values`);
      }
      if (!value.every((v) => valueFits(type, v))) {
        return fail(`${path}.value`, `every value must be of type ${type}`);
      }
      return { field, op: kind, type, value: value as PluginDataScalar[] };
    }
    if (kind === PluginDataFilterOp.Prefix && type !== PluginDataFieldType.Text && type !== PluginDataFieldType.Time) {
      return fail(`${path}.op`, "prefix needs a text field");
    }
    if (RANGE_OPS.has(kind) && type === PluginDataFieldType.Bool) {
      return fail(`${path}.op`, `${kind} does not apply to a bool field`);
    }
    if (!valueFits(type, value)) {
      return fail(`${path}.value`, `value must be of type ${type}`);
    }
    return { field, op: kind, type, value };
  };
  const walk = (node: unknown, path: string, depth: number): PluginDataFilter | null => {
    nodes += 1;
    if (nodes > PLUGIN_DATA_FILTER_LIMITS.maxNodes) {
      return nodes === PLUGIN_DATA_FILTER_LIMITS.maxNodes + 1 ? fail(path, `at most ${PLUGIN_DATA_FILTER_LIMITS.maxNodes} nodes`) : null;
    }
    if (depth > PLUGIN_DATA_FILTER_LIMITS.maxDepth) {
      return fail(path, `at most ${PLUGIN_DATA_FILTER_LIMITS.maxDepth} levels deep`);
    }
    if (!isRecord(node)) {
      return fail(path, "a filter node must be an object");
    }
    if (PluginDataFilterCombinator.Not in node) {
      const inner = walk(node[PluginDataFilterCombinator.Not], `${path}.not`, depth + 1);
      return inner === null ? null : { not: inner };
    }
    for (const key of [PluginDataFilterCombinator.And, PluginDataFilterCombinator.Or] as const) {
      if (key in node) {
        const list = node[key];
        if (!Array.isArray(list) || list.length === 0) {
          return fail(`${path}.${key}`, `${key} needs a non-empty list`);
        }
        const parts = list.map((child, index) => walk(child, `${path}.${key}[${index}]`, depth + 1));
        return parts.some((p) => p === null) ? null : ({ [key]: parts } as unknown as PluginDataFilter);
      }
    }
    return leaf(node, path);
  };
  const filter = walk(raw, "$", 1);
  return filter === null || errors.length > 0 ? { ok: false, errors } : { ok: true, value: filter };
}

/** `[{ field, dir }]` over the same fields as the filter; `dir` defaults to asc. The storage adds the id as the last key. */
export function parsePluginOrder(raw: unknown, manifest: Pick<PluginCollectionManifest, "fields">): PluginDataFilterParse<readonly PluginDataOrder[]> {
  const errors: PluginDataFilterError[] = [];
  if (!Array.isArray(raw) || raw.length > PLUGIN_DATA_FILTER_LIMITS.maxOrderFields) {
    return { ok: false, errors: [{ path: "$", message: `order must be a list of at most ${PLUGIN_DATA_FILTER_LIMITS.maxOrderFields} entries` }] };
  }
  const order: PluginDataOrder[] = [];
  raw.forEach((entry, index) => {
    const field = isRecord(entry) ? entry["field"] : undefined;
    const dir = isRecord(entry) ? (entry["dir"] ?? PluginDataOrderDirection.Asc) : undefined;
    const type = typeof field === "string" ? pluginFieldType(manifest, field) : null;
    if (typeof field !== "string" || type === null) {
      errors.push({ path: `$[${index}].field`, message: "field is not declared or not orderable" });
    } else if (dir !== PluginDataOrderDirection.Asc && dir !== PluginDataOrderDirection.Desc) {
      errors.push({ path: `$[${index}].dir`, message: "dir must be asc or desc" });
    } else {
      order.push({ field, dir, type });
    }
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: order };
}

/** The opaque cursor: the last row's sort values (one per order field) and its id. */
export type PluginDataCursor = { readonly values: readonly (PluginDataScalar | null)[]; readonly id: string };

export function encodePluginCursor(cursor: PluginDataCursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify([cursor.values, cursor.id]));
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Null when `text` is not a cursor this module made. */
export function decodePluginCursor(text: string): PluginDataCursor | null {
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    const parsed: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
    if (!Array.isArray(parsed) || parsed.length !== 2 || !Array.isArray(parsed[0]) || typeof parsed[1] !== "string") {
      return null;
    }
    const values: unknown[] = parsed[0];
    return values.every((v) => v === null || ["string", "number", "boolean"].includes(typeof v))
      ? { values: values as (PluginDataScalar | null)[], id: parsed[1] }
      : null;
  } catch {
    return null;
  }
}
