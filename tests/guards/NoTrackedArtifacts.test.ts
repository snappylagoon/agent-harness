import { expect, test } from "bun:test";

import { trackedFiles } from "./Imports";
import { ratchetProblems } from "./Ratchet";

// Databases, logs and run output are made by running things, not written by hand: none is tracked (.gitignore ignores them).
// No exceptions are recorded for this rule, and none may be added.

const EXTENSIONS = [".db", ".db-wal", ".db-shm", ".sqlite", ".sqlite3", ".log"];
const RUN_OUTPUT = "work/";

/** The tracked paths that are a database, a log or under `work/`: empty when the repository is clean. */
export function trackedArtifacts(paths: readonly string[]): string[] {
  return paths.filter((path) => EXTENSIONS.some((ext) => path.endsWith(ext)) || path.startsWith(RUN_OUTPUT));
}

test.each([
  ["a database at the root", ["agent.db", "README.md"], ["agent.db"]],
  ["a journal file and a sqlite file", ["data/a.db-wal", "x/b.db-shm", "c.sqlite", "d.sqlite3"], ["data/a.db-wal", "x/b.db-shm", "c.sqlite", "d.sqlite3"]],
  ["a log", ["scripts/run.log"], ["scripts/run.log"]],
  ["run output under work/", ["work/golden/report/calibration.md"], ["work/golden/report/calibration.md"]],
  ["sources and a folder that only contains the word", ["scripts/work/Notes.ts", "docs/DB.md", "src/db/Storage.ts"], []],
] as const)("trackedArtifacts: %s", (_label, paths, expected) => {
  expect(trackedArtifacts(paths)).toEqual([...expected]);
});

test("no tracked file is a database, a log or run output", () => {
  const found: Record<string, number> = {};
  for (const path of trackedArtifacts(trackedFiles([], [""]))) {
    found[path] = 1;
  }
  expect(ratchetProblems("trackedArtifact", found)).toEqual([]);
});
