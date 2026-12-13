import { describe, expect, test } from "bun:test";

import {
  advance,
  doneOf,
  expectedTotals,
  formatDone,
  formatHeartbeat,
  formatOverall,
  overallOf,
  parseTestLine,
  startProgress,
} from "../../scripts/golden/Progress";
import type { Progress, TestLine } from "../../scripts/golden/Progress";
import type { GoldenReport } from "../../scripts/Golden";

// The rows are real lines of work/golden/report/*.log (G05, G00-bdd, G00-guards, G00-unit) and of `bun test` outside an agent.
const LINES: [string, string, TestLine | undefined][] = [
  ["bun pass", "(pass) one [0.06ms]", { kind: "test", outcome: "pass", name: "one" }],
  ["bun pass, no time", "(pass) Feature: x > Scenario: y", { kind: "test", outcome: "pass", name: "Feature: x > Scenario: y" }],
  [
    "bun fail with a slow time",
    "(fail) G05 permission.check > a read-only file read is allowed on the decision endpoint with no person prompt [61099.08ms]",
    { kind: "test", outcome: "fail", name: "G05 permission.check > a read-only file read is allowed on the decision endpoint with no person prompt" },
  ],
  ["bun skip", "(skip) two", { kind: "test", outcome: "skip", name: "two" }],
  ["bun todo is a skip", "(todo) later [0.1ms]", { kind: "test", outcome: "skip", name: "later" }],
  ["bdd header", "── 436 scenarios to run (0 skipped) ──", { kind: "bdd-total", total: 436 }],
  [
    "bdd start",
    "[  1/436] ▶ Approvals that move up the chain of sessions > a sub-agent's write is answered at the origin session",
    { kind: "bdd-start", name: "Approvals that move up the chain of sessions > a sub-agent's write is answered at the origin session" },
  ],
  ["bdd end ok", "[  1/436] ✔ 2.4s  pass 1  fail 0  elapsed 2s", { kind: "bdd-end", ok: true }],
  ["bdd end failed", "[  9/436] ✘ 1.0s  pass 8  fail 1  elapsed 20s  FAILED: boom", { kind: "bdd-end", ok: false }],
  ["retry", "RETRY: provider throttle, running the step once more", { kind: "reset" }],
  ["bun summary is not a test", " 3 pass", undefined],
  ["bun file header", "tests\golden\operations\PermissionCheck.golden.test.ts:", undefined],
  ["a log line", "golden G05 shadow never decides: tokens=4 cost_usd=0.000000 unpriced_turns=1", undefined],
  ["an error line", "error: STALE: permission.check run of c5ba4d33 is stored: not done in 60000 ms", undefined],
];

function feed(id: string, lines: string[]): { state: Progress; failed: string[] } {
  let state = startProgress();
  const failed: string[] = [];
  for (const line of lines) {
    const next = advance(state, line, id);
    state = next.state;
    if (next.failed !== undefined) failed.push(next.failed);
  }
  return { state, failed };
}

describe("parseTestLine", () => {
  test.each(LINES)("%s", (_name, line, want) => expect(parseTestLine(line)).toEqual(want));
});

describe("the counter", () => {
  test("a bun step counts (pass), (fail) and (skip) lines and names each failure once, though bun prints it again in its summary", () => {
    const { state, failed } = feed("G05", ["(pass) a [1ms]", "(fail) b [2ms]", "(skip) c", "(pass) d [1ms]", "(fail) b [2ms]", " 2 pass", " 1 fail"]);
    expect(state.tally).toEqual({ passed: 2, failed: 1, skipped: 1 });
    expect(failed).toEqual(["b"]);
  });

  test("a bun step ignores the BDD header and takes its total from the last run", () => {
    const { state } = feed("G00-full", ["── 436 scenarios to run (0 skipped) ──", "[  1/436] ✔ 2.4s  pass 1  fail 0  elapsed 2s", "(pass) a [1ms]"]);
    expect(state.announced).toBeUndefined();
    expect(doneOf(state.tally)).toBe(1);
  });

  test("the BDD step counts the [k/N] lines, takes N from the header and names a failed scenario", () => {
    const { state, failed } = feed("G00-bdd", [
      "── 436 scenarios to run (0 skipped) ──",
      "[  1/436] ▶ F > one",
      "(pass) Feature: F > Scenario: one",
      "[  1/436] ✔ 2.4s  pass 1  fail 0  elapsed 2s",
      "[  2/436] ▶ F > two",
      "[  2/436] ✘ 1.0s  pass 1  fail 1  elapsed 3s  FAILED: boom",
      "(fail) Feature: F > Scenario: two [1000ms]",
    ]);
    expect(state.announced).toBe(436);
    expect(state.tally).toEqual({ passed: 1, failed: 1, skipped: 0 });
    expect(failed).toEqual(["F > two"]);
  });

  test("a second BDD header starts the counts over", () => {
    const { state } = feed("G00-bdd", ["── 3 scenarios to run (0 skipped) ──", "[  1/3] ✔ 1.0s  pass 1  fail 0  elapsed 1s", "── 3 scenarios to run (0 skipped) ──", "[  1/3] ✔ 1.0s  pass 1  fail 0  elapsed 1s"]);
    expect(doneOf(state.tally)).toBe(1);
  });

  test("a retry starts the counts over", () => {
    const { state } = feed("G05", ["(pass) a [1ms]", "RETRY: provider throttle, running the step once more", "(pass) a [1ms]"]);
    expect(doneOf(state.tally)).toBe(1);
  });
});

const report = (steps: { id: string; p: number; f: number; s: number }[]): GoldenReport =>
  ({ steps: steps.map((x) => ({ id: x.id, tests: { passed: x.p, failed: x.f, skipped: x.s } })) }) as unknown as GoldenReport;

describe("expectedTotals", () => {
  test.each([
    ["no report", undefined, {}],
    ["a step's passed, failed and skipped", report([{ id: "G05", p: 3, f: 1, s: 2 }]), { G05: 6 }],
    ["a step with no tests (typecheck) has no estimate", report([{ id: "G00-typecheck", p: 0, f: 0, s: 0 }]), {}],
  ])("%s", (_name, input, want) => expect(expectedTotals(input)).toEqual(want));
});

describe("formatting", () => {
  const four = feed("G05", ["(pass) a", "(pass) b", "(pass) c", "(pass) d"]).state;
  const bdd = feed("G00-bdd", ["── 436 scenarios to run (0 skipped) ──", "[  1/436] ▶ x", "[  1/436] ✔ 1.0s  pass 1  fail 0  elapsed 1s"]).state;

  test.each([
    ["expected from the last run", formatDone(four, 9), "4/~9"],
    ["announced by the runner", formatDone(bdd, 100), "1/436"],
    ["no history", formatDone(four, undefined), "4 so far"],
  ])("a step's tests: %s", (_name, got, want) => expect(got).toBe(want));

  test("heartbeat", () => {
    expect(formatHeartbeat("G05", 85, four, 9, "(pass) d")).toBe("HEARTBEAT G05 85s [tests 4/~9, 0 failed] last: (pass) d");
    expect(formatHeartbeat("G05", 5, startProgress(), undefined, "(no output yet)")).toBe("HEARTBEAT G05 5s [tests 0 so far, 0 failed] last: (no output yet)");
  });

  test("overall: finished, running and waiting steps", () => {
    const o = overallOf(
      [{ id: "a", finished: { passed: 3, failed: 0, skipped: 0 } }, { id: "G05", running: four }, { id: "c" }, { id: "d" }],
      { G05: 9, c: 20 },
      1,
    );
    expect(o).toEqual({ finished: 1, steps: 4, done: 7, total: 32, known: true });
    expect(formatOverall(o)).toBe("[steps 1/4] tests done 7 of ~32");
  });

  test("overall: more done than expected never shows done above the total; no estimate says so far", () => {
    expect(formatOverall(overallOf([{ id: "G05", running: four }], { G05: 2 }, 0))).toBe("[steps 0/1] tests done 4 of ~4");
    expect(formatOverall(overallOf([{ id: "G05", running: four }], {}, 0))).toBe("[steps 0/1] tests done 4 so far");
  });
});
