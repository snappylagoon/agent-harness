import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect } from "bun:test";
import type { IdSource } from "@agent-harness/core/converters/Converter";

// What the Anthropic and Gemini converter tests add to `Support.ts`: golden files that can be rewritten (`UPDATE_GOLDEN=1 bun test
// tests/converters`, then the diff is reviewed like code), a deterministic id source, and a byte stream cut anywhere.

/** The path of one file of a fixture case under `<provider dir>/fixtures/<case>/`. */
export const fixturePath = (providerDir: string, name: string, file: string): string => join(providerDir, "fixtures", name, file);

const updating = (): boolean => process.env["UPDATE_GOLDEN"] === "1";

/** Compare `actual` with the golden JSON file; with `UPDATE_GOLDEN=1` write it instead. Two-space indent. */
export function golden(path: string, actual: unknown): void {
  if (updating()) {
    writeFileSync(path, `${JSON.stringify(actual, null, 2)}\n`);
    return;
  }
  expect(actual).toEqual(JSON.parse(readFileSync(path, "utf8")));
}

/** The same for one JSON value per line. */
export function goldenNdjson(path: string, actual: readonly unknown[]): void {
  if (updating()) {
    writeFileSync(path, `${actual.map((line) => JSON.stringify(line)).join("\n")}\n`);
    return;
  }
  const expected = readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as unknown);
  expect(actual).toEqual(expected);
}

/** `<prefix>1`, `<prefix>2` ... in the order they are asked for. */
export function sequentialIds(): IdSource {
  let count = 0;
  return { next: (prefix) => `${prefix}${++count}` };
}

/** `bytes` cut into pieces of `size` (the last one shorter); a size of 0 is one piece. */
export function cut(bytes: Uint8Array, size: number): Uint8Array[] {
  if (size <= 0) {
    return [bytes];
  }
  const pieces: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += size) {
    pieces.push(bytes.slice(at, at + size));
  }
  return pieces;
}
