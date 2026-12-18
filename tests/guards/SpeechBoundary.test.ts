import { expect, test } from "bun:test";

import { sourceFiles } from "./SourceScan";

// The speech code is a boundary of the host (docs/DICTATION.md, Architecture): it imports only core and itself, and the host reaches it
// through methods/Speech.ts (type SpeechPort) and the package index.

const SPEECH_DIR = "packages/host/src/speech/";
const ENTRIES = ["packages/host/src/methods/Speech.ts", "packages/host/src/index.ts"];
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g;

const specifiersOf = (code: string): string[] => [...code.matchAll(SPECIFIER)].map((match) => match[1]!);
const files = () => sourceFiles().map((file) => ({ path: file.path.replaceAll("\\", "/"), specifiers: specifiersOf(file.code) }));

test("speech imports: the speech code imports node, core and itself only", () => {
  const stray = files()
    .filter((file) => file.path.startsWith(SPEECH_DIR))
    .flatMap((file) => file.specifiers.filter((s) => !(s.startsWith("node:") || s.startsWith("./") || s === "@agent-harness/core")).map((s) => `${file.path}: ${s}`));
  expect(stray).toEqual([]);
});

test("speech reach: only methods/Speech.ts and the package index import the speech code", () => {
  const reach = files()
    .filter((file) => !file.path.startsWith(SPEECH_DIR) && !ENTRIES.includes(file.path))
    .flatMap((file) => file.specifiers.filter((s) => s.includes("/speech/")).map((s) => `${file.path}: ${s}`));
  expect(reach).toEqual([]);
});
