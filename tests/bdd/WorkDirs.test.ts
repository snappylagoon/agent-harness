import { expect, test } from "bun:test";

import { WORK_MAX_AGE_MS, sweepDecision } from "./WorkDirs";

const HOUR = 60 * 60 * 1000;

test.each([
  ["a folder of a process that is gone", ".work-4242-ab12cd", false, HOUR, "delete"],
  ["a folder of a running process", ".work-4242-ab12cd", true, HOUR, "keep"],
  ["a folder over a day old, though its process id is alive (reused)", ".work-4242-ab12cd", true, WORK_MAX_AGE_MS + 1, "delete"],
  ["a folder just under a day old, process alive", ".work-4242-ab12cd", true, WORK_MAX_AGE_MS, "keep"],
  ["a name that is not ours", "work-4242", false, WORK_MAX_AGE_MS * 9, "keep"],
  ["a name without a process id", ".work-ab12cd", false, WORK_MAX_AGE_MS * 9, "keep"],
] as const)("sweep: %s", (_label, name, alive, ageMs, expected) => {
  expect(sweepDecision(name, () => alive, ageMs)).toBe(expected);
});
