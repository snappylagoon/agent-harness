export function jsonCopy<T>(value: T): T {
  return copied(value) as T;
}

function copied(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return new Uint8Array(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  const toJson = (value as { toJSON?: unknown }).toJSON;
  if (typeof toJson === "function") {
    return copied((toJson as () => unknown).call(value));
  }
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined || typeof item === "function" ? null : copied(item)));
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined && typeof item !== "function") {
      out[key] = copied(item);
    }
  }
  return out;
}
