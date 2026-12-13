import { describe, expect, test } from "bun:test";

import { agreementOf, calibrationBins, latencyAndCostOf, percentile, valuesAgree } from "@agent-harness/core/operations/Calibration";
import { FEATURES_MAX_CHARS, FEATURES_MAX_ITEMS, redactFeatures } from "@agent-harness/core/operations/Run";

describe("agreement", () => {
  const cases: [string, Parameters<typeof agreementOf>[0], ReturnType<typeof agreementOf>][] = [
    ["empty", [], { agree: 0, disagree: 0, abstain: 0, rate: null }],
    ["all agree", [{ shadowValue: true, decidedValue: true }, { shadowValue: "a", decidedValue: "a" }], { agree: 2, disagree: 0, abstain: 0, rate: 1 }],
    ["mixed with an abstention", [{ shadowValue: true, decidedValue: true }, { shadowValue: false, decidedValue: true }, { shadowValue: null, decidedValue: true }], { agree: 1, disagree: 1, abstain: 1, rate: 0.5 }],
    ["a run that decided nothing is left out", [{ shadowValue: true, decidedValue: undefined }], { agree: 0, disagree: 0, abstain: 0, rate: null }],
  ];
  test.each(cases)("%s", (_name, samples, expected) => {
    expect(agreementOf(samples)).toEqual(expected);
  });

  test("values agree by a key-order-stable JSON comparison", () => {
    expect(valuesAgree({ a: 1, b: [2] }, { b: [2], a: 1 })).toBe(true);
    expect(valuesAgree({ a: 1 }, { a: 2 })).toBe(false);
  });
});

describe("calibration bins", () => {
  test("bins hold the mean confidence and the agreement rate; 1.0 falls in the last bin", () => {
    const bins = calibrationBins(
      [
        { shadowValue: true, decidedValue: true, confidence: 1 },
        { shadowValue: true, decidedValue: false, confidence: 0.9 },
        { shadowValue: false, decidedValue: false, confidence: 0.1 },
      ],
      2,
    );
    expect(bins).toEqual([
      { lower: 0, upper: 0.5, n: 1, meanConfidence: 0.1, agreementRate: 1 },
      { lower: 0.5, upper: 1, n: 2, meanConfidence: 0.95, agreementRate: 0.5 },
    ]);
  });

  test("a missing confidence, an abstention and an undecided run are excluded; no samples give empty bins", () => {
    const bins = calibrationBins(
      [
        { shadowValue: true, decidedValue: true, confidence: null },
        { shadowValue: null, decidedValue: true, confidence: 0.5 },
        { shadowValue: true, decidedValue: undefined, confidence: 0.5 },
      ],
      4,
    );
    expect(bins).toHaveLength(4);
    expect(bins.every((bin) => bin.n === 0 && bin.meanConfidence === null && bin.agreementRate === null)).toBe(true);
  });
});

describe("latency and cost", () => {
  test("percentiles by nearest rank and a summed cost", () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(latencyAndCostOf([{ latencyMs: 10, cost: 0.25 }, { latencyMs: 30, cost: null }, { latencyMs: null, cost: 0.25 }])).toEqual({ n: 3, p50: 10, p95: 30, cost: 0.5 });
  });
});

describe("redactFeatures", () => {
  test("redacts then bounds strings, lists and depth", () => {
    expect(redactFeatures("token sk-1", (text) => text.replace("sk-1", "***"))).toBe("token ***");
    expect((redactFeatures("x".repeat(FEATURES_MAX_CHARS + 50)) as string).length).toBe(FEATURES_MAX_CHARS);
    expect((redactFeatures(Array.from({ length: FEATURES_MAX_ITEMS + 5 }, (_, i) => i)) as number[]).length).toBe(FEATURES_MAX_ITEMS);
    expect(redactFeatures({ a: { b: { c: { d: { e: 1 } } } }, skip: undefined })).toEqual({ a: { b: { c: { d: null } } } });
  });
});
