import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "./SourceScan";

// `.stignore` (Syncthing, per device, never tracked) mirrors the root `.gitignore`: every pattern of the one has an entry in the other,
// so the two cannot drift. Syncthing's syntax differs (`//` comments, no trailing slash, `(?d)`/`(?i)` prefixes), so the lines are
// compared normalised. Skipped where there is no `.stignore` (a fresh clone, CI).

/** Patterns that are in `.gitignore` only, with the reason. */
const GIT_ONLY: readonly string[] = [];

const normalise = (line: string): string => line.trim().replace(/^(?:\(\?[di]\))+/, "").replace(/^\//, "").replace(/\/$/, "");

/** The normalised patterns of a text: comments (`#` in git, `//` in Syncthing) and blanks dropped. */
export function patterns(text: string, comment: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith(comment))
    .map(normalise);
}

test.each([
  ["a trailing slash and an anchor are the same entry", "node_modules/\n/data/\n", ["node_modules", "data"]],
  ["comments and blanks are dropped", "# note\n\n*.log\n", ["*.log"]],
] as const)("patterns: %s", (_label, text, expected) => {
  expect(patterns(text, "#")).toEqual([...expected]);
});

test("every root .gitignore pattern has an entry in .stignore", () => {
  const stignore = join(ROOT, ".stignore");
  if (!existsSync(stignore)) {
    return;
  }
  const have = new Set(patterns(readFileSync(stignore, "utf8"), "//"));
  const missing = patterns(readFileSync(join(ROOT, ".gitignore"), "utf8"), "#").filter((pattern) => !have.has(pattern) && !GIT_ONLY.includes(pattern));
  expect(missing).toEqual([]);
});
