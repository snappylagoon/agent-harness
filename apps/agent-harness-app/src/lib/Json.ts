
export type Dict = Record<string, unknown>;

export const isDict = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);

export const asDict = (value: unknown): Dict => (isDict(value) ? value : {});

export const asString = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);

export const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export const pick = (source: Dict, ...keys: string[]): unknown => {
  for (const key of keys) {
    if (key in source) {
      return source[key];
    }
  }
  return undefined;
};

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
