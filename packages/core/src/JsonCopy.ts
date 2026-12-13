/**
 * A deep copy of `value` as JSON would write it (`toJSON` called, `undefined` and functions left out, a date as its text,
 * a non-finite number as null), with one difference: bytes stay bytes. A file part's `data` is a `Uint8Array`; through
 * `JSON.parse(JSON.stringify(...))` it becomes `{"0":1,...}`, which no longer parses as a file. The storage codec writes
 * bytes as `$bytes` and reads them back.
 */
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
