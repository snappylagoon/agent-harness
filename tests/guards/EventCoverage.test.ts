import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sourceFiles } from "./SourceScan";

// Event coverage: a repository that writes must emit an event (emitEvent) or be listed in event-coverage.json with a
// reason. The list may only shrink: a row whose file now emits, writes nothing or is gone is stale and must be removed.

type Silent = { readonly file: string; readonly reason: string };
const silent: readonly Silent[] = JSON.parse(readFileSync(join(import.meta.dir, "event-coverage.json"), "utf8")).silent;

const REPOSITORIES = "packages/storage/src/orm/mikro/repositories/";
const WRITES = /\bunit\.(insert|update|delete|race)\(/;

const repositories = sourceFiles().filter((file) => file.path.startsWith(REPOSITORIES));
const writers = repositories.filter((file) => WRITES.test(file.code));
const emits = (path: string): boolean => (repositories.find((file) => file.path === path)?.code ?? "").includes("emitEvent(");
const listed = new Set(silent.map((row) => row.file));

test("a repository with writes emits an event or is listed: emit an event, do not add to the list", () => {
  const missing = writers.filter((file) => !file.code.includes("emitEvent(") && !listed.has(file.path)).map((file) => file.path);
  expect(missing).toEqual([]);
});

test.each([
  ["no longer exists", (row: Silent) => !repositories.some((file) => file.path === row.file)],
  ["now emits an event", (row: Silent) => emits(row.file)],
  ["no longer writes", (row: Silent) => repositories.some((file) => file.path === row.file) && !writers.some((file) => file.path === row.file)],
  ["has no reason", (row: Silent) => row.reason.trim() === ""],
])("a listed file that %s is a stale row: remove it from event-coverage.json", (_rule, stale) => {
  expect(silent.filter(stale).map((row) => row.file)).toEqual([]);
});
