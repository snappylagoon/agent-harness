import { describe, expect, test } from "bun:test";

import { thresholdForPrecision } from "@agent-harness/core/operations/Precision";

const sample = (score: number, relevant: boolean) => ({ score, relevant });

describe("thresholdForPrecision", () => {
  const samples = [sample(0.95, true), sample(0.9, true), sample(0.8, true), sample(0.7, false), sample(0.6, true), sample(0.3, false)];

  test.each([
    { target: 1, expected: 0.8 },
    { target: 0.8, expected: 0.6 },
    { target: 0.5, expected: 0.3 },
  ])("the lowest score whose picks are right $target of the time is $expected", ({ target, expected }) => {
    expect(thresholdForPrecision(samples, target)).toBe(expected);
  });

  test("none reaches the target: null", () => {
    expect(thresholdForPrecision([sample(0.9, false)], 0.5)).toBeNull();
    expect(thresholdForPrecision([], 0.5)).toBeNull();
  });

  test("ties are taken whole", () => {
    expect(thresholdForPrecision([sample(0.9, true), sample(0.8, true), sample(0.8, false)], 1)).toBe(0.9);
  });

  test.each([{ target: 1.2 }, { target: -0.1 }])("a target of $target is refused", ({ target }) => {
    expect(() => thresholdForPrecision(samples, target)).toThrow(RangeError);
  });
});
