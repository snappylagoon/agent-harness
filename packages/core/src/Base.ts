import { z } from "zod";


export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export const JsonValueSchema = z.json() as unknown as z.ZodType<JsonValue>;

export function dropNulls(data: unknown): unknown {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return data;
  }
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== null && value !== undefined));
}

export function sparseObject<S extends z.ZodRawShape>(shape: S) {
  return z.preprocess(dropNulls, z.strictObject(shape));
}

export type MergeRules = {
  readonly mergesKeys?: readonly string[];
  readonly groups?: Readonly<Record<string, MergeRules>>;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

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
