import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect } from "bun:test";
import type { IdSource } from "@agent-harness/core/converters/Converter";


export const fixturePath = (providerDir: string, name: string, file: string): string => join(providerDir, "fixtures", name, file);

const updating = (): boolean => process.env["UPDATE_GOLDEN"] === "1";

export function golden(path: string, actual: unknown): void {
  if (updating()) {
    writeFileSync(path, `${JSON.stringify(actual, null, 2)}\n`);
    return;
  }
  expect(actual).toEqual(JSON.parse(readFileSync(path, "utf8")));
}

export function goldenNdjson(path: string, actual: readonly unknown[]): void {
  if (updating()) {
    writeFileSync(path, `${actual.map((line) => JSON.stringify(line)).join("\n")}\n`);
    return;
  }
  const expected = readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as unknown);
  expect(actual).toEqual(expected);
}

export function sequentialIds(): IdSource {
  let count = 0;
  return { next: (prefix) => `${prefix}${++count}` };
}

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
