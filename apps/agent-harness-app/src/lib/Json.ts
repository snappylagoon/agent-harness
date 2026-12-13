// Small readers for loosely typed payloads (feed events and open maps are `unknown` by contract): each returns a safe default.

export type Dict = Record<string, unknown>;

export const isDict = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);

export const asDict = (value: unknown): Dict => (isDict(value) ? value : {});

export const asString = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);

export const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The first of `keys` that `source` has: open maps are camelCase today, a snake_case spelling is read too. */
export const pick = (source: Dict, ...keys: string[]): unknown => {
  for (const key of keys) {
    if (key in source) {
      return source[key];
    }
  }
  return undefined;
};

/** A value as text for display: a string as is, anything else as indented JSON. */
export const show = (value: unknown): string => {
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return String(value);
  }
};
