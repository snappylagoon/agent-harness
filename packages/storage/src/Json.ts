/**
 * The JSON every storage adapter writes into a text column: plain JSON that also keeps what JSON cannot. A `Date` is written as
 * `{"$date": iso}` and a `Uint8Array` as `{"$bytes": base64}`, and both come back as they were (the Python
 * `model_dump(mode="json")` and validate round-trip the same two). The tags are exact, so a string that merely looks like a date
 * stays a string. Every ORM adapter uses this codec, so any of them reads another's rows.
 */

export function encodeJson(value: unknown): string {
  return JSON.stringify(value, function replacer(this: Record<string, unknown>, key: string, item: unknown): unknown {
    const original = this[key];
    if (original instanceof Date) {
      return { $date: original.toISOString() };
    }
    if (original instanceof Uint8Array) {
      return { $bytes: Buffer.from(original).toString("base64") };
    }
    return item;
  });
}

export function decodeJson(text: string): unknown {
  // A unicode escape can spell part of a tag key in data written by another encoder.
  if (!text.includes('"$date"') && !text.includes('"$bytes"') && !text.includes("\\u")) {
    return JSON.parse(text);
  }
  return JSON.parse(text, (_key: string, item: unknown): unknown => {
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const keys = Object.keys(item);
      const tagged = item as Record<string, unknown>;
      if (keys.length === 1 && keys[0] === "$date" && typeof tagged["$date"] === "string") {
        return new Date(tagged["$date"]);
      }
      if (keys.length === 1 && keys[0] === "$bytes" && typeof tagged["$bytes"] === "string") {
        return new Uint8Array(Buffer.from(tagged["$bytes"], "base64"));
      }
    }
    return item;
  });
}
