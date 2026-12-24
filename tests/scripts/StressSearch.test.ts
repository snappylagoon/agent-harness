import { describe, expect, test } from "bun:test";

import { BudgetLevel, type BudgetVerdict } from "../../scripts/stress/Budgets";
import { type SearchOptions, type StepOutcome, StoppedBy, describeBreak, linearSteps, searchBreakingPoint } from "../../scripts/stress/Search";
import { Level } from "../../scripts/stress/Ui";

const verdict = (outcome: Level): BudgetVerdict => ({ id: "lease_wait_timeouts", level: BudgetLevel.Fail, value: outcome === Level.Fail ? 1 : 0, limit: 0, outcome });
const outcomeOf = (n: number, pass: boolean, extra: Partial<StepOutcome> = {}): StepOutcome => ({ n, verdicts: [verdict(pass ? Level.Pass : Level.Fail)], stale: null, hostDead: false, ...extra });
/** A runner that fails at or above `breakAt`; `calls` records the order of runs. */
const runner = (breakAt: number, calls: number[] = [], extra: (n: number) => Partial<StepOutcome> = () => ({})) => async (n: number): Promise<StepOutcome> => {
  calls.push(n);
  return outcomeOf(n, n < breakAt, extra(n));
};
const LADDER = [1, 2, 4, 8, 16];
const search = (runStep: SearchOptions["runStep"], over: Partial<SearchOptions> = {}) => searchBreakingPoint({ steps: LADDER, runStep, ...over });

describe("search", () => {
  test("all passing reaches the ladder end", async () => {
    const result = await search(runner(1000));
    expect(result.stoppedBy).toBe(StoppedBy.LadderEnd);
    expect(result.largestPassing).toBe(16);
    expect(result.firstFailing).toBeNull();
  });
  test("a break at 8 bisects between 4 and 8, then confirms 8 twice", async () => {
    const calls: number[] = [];
    const result = await search(runner(8, calls));
    expect(calls).toEqual([1, 2, 4, 8, 6, 7, 8, 8]);
    expect(result.stoppedBy).toBe(StoppedBy.BreakingPoint);
    expect(result.largestPassing).toBe(7);
    expect(result.firstFailing).toBe(8);
    expect(result.band).toBeNull();
  });
  test("a boundary that passes on a re-run is a band", async () => {
    let boundaryRuns = 0;
    const result = await search(async (n) => {
      if (n === 8) boundaryRuns++;
      return outcomeOf(n, n < 8 || (n === 8 && boundaryRuns > 1), {});
    }, { bisections: 0 });
    expect(result.band).toEqual({ low: 4, high: 8 });
  });
  test("a break names the first violated budget", async () => {
    const result = await search(runner(2));
    expect(result.firstViolated?.id).toBe("lease_wait_timeouts");
    expect(describeBreak(result)).toContain("breaks at N = 2: lease_wait_timeouts");
    expect(describeBreak(result)).toContain("largest passing N = 1");
  });
  test("a break at the first step has no passing N", async () => {
    const result = await search(runner(1));
    expect(result.largestPassing).toBeNull();
    expect(describeBreak(result)).toContain("largest passing N = none");
  });
  test("a band is described as a band", async () => {
    const text = describeBreak({ largestPassing: 4, firstFailing: 8, band: { low: 4, high: 8 }, firstViolated: null, stoppedBy: StoppedBy.BreakingPoint, steps: [] });
    expect(text).toContain("between N = 4 and N = 8");
  });
});

describe("early stops", () => {
  test.each([
    ["stale", { stale: "STALE: step" }, StoppedBy.Stale],
    ["host dead", { hostDead: true }, StoppedBy.HostDead],
  ])("%s stops at once", async (_name, extra, expected) => {
    const calls: number[] = [];
    const result = await search(runner(1000, calls, (n) => (n === 4 ? extra : {})));
    expect(result.stoppedBy).toBe(expected);
    expect(calls).toEqual([1, 2, 4]);
  });
  test("an aborted signal stops before the next step", async () => {
    const ctl = new AbortController();
    const calls: number[] = [];
    const result = await search(async (n) => { calls.push(n); ctl.abort(); return outcomeOf(n, true); }, { signal: ctl.signal });
    expect(result.stoppedBy).toBe(StoppedBy.Aborted);
    expect(calls).toEqual([1]);
  });
  test("the wall limit stops before the next step", async () => {
    let clock = 0;
    const result = await search(async (n) => { clock += 100; return outcomeOf(n, true); }, { wallLimitMs: 150, now: () => clock });
    expect(result.stoppedBy).toBe(StoppedBy.WallLimit);
    expect(result.steps.map((s) => s.n)).toEqual([1, 2]);
  });
  test("each step logs one progress line", async () => {
    const lines: string[] = [];
    await search(runner(1000), { log: (l) => lines.push(l) });
    expect(lines).toHaveLength(LADDER.length);
  });
});

describe("linear ladder", () => {
  test.each([[1, 4, [1, 2, 3, 4]], [3, 3, [3]], [5, 2, []]] as const)("linearSteps(%d, %d)", (from, to, expected) => {
    expect(linearSteps(from, to)).toEqual([...expected]);
  });
  test("it stops at the first failing step: no bisection, no confirm run", async () => {
    const calls: number[] = [];
    const result = await searchBreakingPoint({ steps: linearSteps(1, 10), linear: true, runStep: runner(4, calls) });
    expect(calls).toEqual([1, 2, 3, 4]);
    expect(result).toMatchObject({ stoppedBy: StoppedBy.BreakingPoint, largestPassing: 3, firstFailing: 4, band: null });
  });
  test("it reaches the end of the ladder when every step passes", async () => {
    const calls: number[] = [];
    const result = await searchBreakingPoint({ steps: linearSteps(1, 3), linear: true, runStep: runner(99, calls) });
    expect(calls).toEqual([1, 2, 3]);
    expect(result.stoppedBy).toBe(StoppedBy.LadderEnd);
  });
});
