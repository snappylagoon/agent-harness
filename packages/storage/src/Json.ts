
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
