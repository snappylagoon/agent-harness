import { z } from "zod";

/**
 * The one configuration every value type in this layer shares. A Python `FrozenModel` is a strict (closed), readonly
 * zod object: `z.strictObject({...})` ... `.readonly()`. A malformed value is unconstructable: `parse` throws.
 */

/** Any JSON value: what `dict[str, JsonValue]` was. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export const JsonValueSchema = z.json() as unknown as z.ZodType<JsonValue>;

/** Drops `null` and `undefined` entries of a plain object: in a sparse value `null` means "left out", never a value. */
export function dropNulls(data: unknown): unknown {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return data;
  }
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== null && value !== undefined));
}

/**
 * A settings value in which `null` means "left out", never a value (a `SparseModel`). Declare each field `.optional()`.
 * What a value sets is the set of its own keys; a sparse value is a group: it merges field by field.
 * Add `.superRefine(...)` and then `.readonly()` to the result.
 */
export function sparseObject<S extends z.ZodRawShape>(shape: S) {
  return z.preprocess(dropNulls, z.strictObject(shape));
}

/** How a layer merges one value: which dict fields merge key by key, and which nested groups merge field by field. */
export type MergeRules = {
  readonly mergesKeys?: readonly string[];
  readonly groups?: Readonly<Record<string, MergeRules>>;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

/**
 * `base` with the fields `over` sets (own keys whose value is not `undefined`). A dict field named in
 * `rules.mergesKeys` merges key by key (the layer's keys win); a nested group named in `rules.groups` merges field by
 * field; anything else it sets replaces what was there. What `over` leaves out is inherited.
 */
export function merged<M extends object>(base: M, over: Partial<M>, rules: MergeRules = {}): M {
  const update: Record<string, unknown> = {};
  for (const [name, next] of Object.entries(over)) {
    if (next === undefined) {
      continue;
    }
    const previous = (base as Record<string, unknown>)[name];
    const groupRules = rules.groups?.[name];
    if (rules.mergesKeys?.includes(name) && isPlainObject(next) && isPlainObject(previous)) {
      update[name] = { ...previous, ...next };
    } else if (groupRules !== undefined && isPlainObject(next) && isPlainObject(previous)) {
      update[name] = merged(previous, next, groupRules);
    } else {
      update[name] = next;
    }
  }
  return Object.freeze({ ...base, ...update });
}

/** A Python-style `repr` for the error messages that quote what was wrong: `'text'`, `['a', 'b']`. */
export function repr(value: unknown): string {
  if (typeof value === "string") {
    return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
  }
  if (Array.isArray(value)) {
    return `[${value.map(repr).join(", ")}]`;
  }
  if (value !== null && typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

/** The path of a URL or a plain path, without its query and fragment (`urlsplit(x).path`). */
export function urlPath(text: string): string {
  let path = text;
  const scheme = text.indexOf("://");
  if (scheme >= 0) {
    const rest = text.slice(scheme + 3);
    const slash = rest.search(/[/?#]/);
    path = slash < 0 ? "" : rest.slice(slash);
  }
  const cut = path.search(/[?#]/);
  return cut < 0 ? path : path.slice(0, cut);
}
