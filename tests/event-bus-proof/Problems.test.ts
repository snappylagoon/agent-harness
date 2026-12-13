import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DONE_WHEN_TESTS, PROBLEM_TESTS } from "./Problems";

const root = join(import.meta.dir, "..", "..");

describe("the proof of the event bus plan", () => {
  test.each([1, 2, 3, 4, 5, 6, 7, 8, 9])("problem %i has a test", (problem) => {
    expect(PROBLEM_TESTS.some((row) => row.problem === problem)).toBe(true);
  });

  test.each([2, 3, 4, 5, 6, 7, 8])("done-when item %i has a test", (item) => {
    expect(DONE_WHEN_TESTS.some((row) => row.item === item)).toBe(true);
  });

  test.each([...PROBLEM_TESTS, ...DONE_WHEN_TESTS].map((row) => [row.file, row.test] as const))("%s holds the test %p", (file, title) => {
    expect(readFileSync(join(root, file), "utf8")).toContain(title);
  });
});
