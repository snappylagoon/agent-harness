import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ratchetProblems } from "./Ratchet";
import { ROOT } from "./SourceScan";


const STEP = /\.step\(\s*("(?:[^"\\]|\\.)*"|`[^`]*`)\s*,/g;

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
