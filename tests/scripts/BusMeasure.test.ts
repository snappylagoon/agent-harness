import { describe, expect, it } from "bun:test";

import { staleOf } from "../../scripts/Golden";
import { amplificationVerdict, formatStep, latencyVerdict, parseArgs, percentile, planOf, scalingVerdict, statsOf, throughputVerdict, Verdict } from "../../scripts/busmeasure/Pure";

describe("bus measurement helpers", () => {
  it.each([
    [[], 95, Number.NaN],
    [[5], 95, 5],
    [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50, 5],
    [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95, 10],
    [[10, 1, 5, 3], 100, 10],
    [[10, 1, 5, 3], 1, 1],
  ])("percentile of %j at %d is %d", (values, p, expected) => {
    expect(percentile(values, p)).toBe(expected);
  });

  it("statsOf gives the count, p50, p95 and max", () => {
    expect(statsOf([4, 1, 3, 2])).toEqual({ count: 4, p50: 2, p95: 4, max: 4 });
  });

  it.each([
    [0, "a/b", "start", "[   0.0s] a/b: start"],
    [12_345, "postgres/latency", "done", "[  12.3s] postgres/latency: done"],
  ])("a step line at %d ms", (ms, step, text, line) => {
    expect(formatStep(ms, step, text)).toBe(line);
  });

  it.each([
    [[], true],
    [["--quick"], true],
    [["--backend=libsql"], true],
    [["--step-timeout-ms=5000"], true],
    [["--backend=mysql"], false],
    [["--quick=1"], false],
    [["--step-timeout-ms=0"], false],
    [["--nope"], false],
  ])("arguments %j are ok: %p", (argv, ok) => {
    expect(parseArgs(argv).ok).toBe(ok);
  });

  it("the quick plan is smaller than the full one in every size", () => {
    const quick = planOf(true);
    const full = planOf(false);
    expect(quick.users).toBeLessThan(full.users);
    expect(Math.max(...quick.throughputRates)).toBeLessThan(Math.max(...full.throughputRates));
    expect(Math.max(...full.throughputRates)).toBe(500);
    expect(full.users).toBe(20);
  });

  it.each([
    ["latency under", latencyVerdict(249), Verdict.NotReached],
    ["latency over", latencyVerdict(251), Verdict.Reconsider],
    ["latency unknown", latencyVerdict(Number.NaN), Verdict.NotReached],
    ["reads over", amplificationVerdict(300), Verdict.Reconsider],
    ["throughput high with lag", throughputVerdict(500, 1500), Verdict.Reconsider],
    ["throughput high without lag", throughputVerdict(500, 200), Verdict.NotReached],
    ["throughput low with lag", throughputVerdict(300, 5000), Verdict.NotReached],
    ["scaling 200 over", scalingVerdict(200, 1500), Verdict.Reconsider],
    ["scaling 50 over", scalingVerdict(50, 1500), Verdict.NotReached],
  ])("verdict: %s", (_name, got, want) => {
    expect(got).toBe(want);
  });

  it.each([
    [0, 119_999, false],
    [0, 120_000, true],
    [1000, 1000, false],
  ])("a log last grown at %d is stale at %d: %p", (last, now, expected) => {
    expect(staleOf(last, now, 120_000)).toBe(expected);
  });
});
