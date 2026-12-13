import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ratchetProblems } from "./Ratchet";
import { ROOT } from "./SourceScan";

// A step text is registered once. The same sentence in two registries is two bodies that drift apart (the same text once
// meant an exact answer in one world and "no error" in another). Share the body (`ToolResultSteps.ts` is the pattern) and
// register it on each registry. The repeats that existed when the guard landed are in `ratchet-exceptions.json` (the key is
// the step text, the count its registrations beyond the first) and may only shrink.

const STEP = /\.step\(\s*("(?:[^"\\]|\\.)*"|`[^`]*`)\s*,/g;

/** Each step text registered more than once under tests/bdd, and how many times beyond the first. */
function repeatedSteps(): Record<string, number> {
  const seen = new Map<string, number>();
  for (const path of new Bun.Glob("tests/bdd/**/*.ts").scanSync({ cwd: ROOT })) {
    for (const found of readFileSync(join(ROOT, path), "utf8").matchAll(STEP)) {
      seen.set(found[1]!, (seen.get(found[1]!) ?? 0) + 1);
    }
  }
  return Object.fromEntries([...seen].filter(([, count]) => count > 1).map(([text, count]) => [text, count - 1]));
}

describe("a step text is registered once", () => {
  test("no new repeat", () => {
    expect(ratchetProblems("dup:step", repeatedSteps())).toEqual([]);
  });
});
