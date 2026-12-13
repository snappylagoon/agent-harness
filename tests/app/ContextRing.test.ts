import { describe, expect, test } from "bun:test";

import { RING_CIRCUMFERENCE, ringColor, ringDashOffset, ringFraction, ringWarnT } from "@agent-harness/app/features/chat/ContextRing";

describe("ringFraction", () => {
  test.each([
    { tokens: 79_000, window: 128_000, expected: 79_000 / 128_000 },
    { tokens: 0, window: 200_000, expected: 0 },
    { tokens: 300_000, window: 200_000, expected: 1 },
    { tokens: -5, window: 200_000, expected: 0 },
    { tokens: 10, window: null, expected: null },
    { tokens: 10, window: 0, expected: null },
  ])("$tokens of $window is $expected", ({ tokens, window, expected }) => {
    expect(ringFraction(tokens, window)).toBe(expected);
  });
});

describe("ringDashOffset", () => {
  test.each([
    { fraction: null, expected: RING_CIRCUMFERENCE },
    { fraction: 0, expected: RING_CIRCUMFERENCE },
    { fraction: 0.25, expected: RING_CIRCUMFERENCE * 0.75 },
    { fraction: 1, expected: 0 },
  ])("fraction $fraction", ({ fraction, expected }) => {
    expect(ringDashOffset(fraction)).toBeCloseTo(expected, 9);
  });
});

describe("ringWarnT", () => {
  test.each([
    { fraction: null, expected: 0 },
    { fraction: 0.5, expected: 0 },
    { fraction: 0.8, expected: 0 },
    { fraction: 0.9, expected: 0.5 },
    { fraction: 1, expected: 1 },
    { fraction: 1.5, expected: 1 },
  ])("fraction $fraction", ({ fraction, expected }) => {
    expect(ringWarnT(fraction)).toBeCloseTo(expected, 9);
  });
});

describe("ringColor", () => {
  test.each([
    { t: 0, expected: "var(--primary)" },
    { t: 0.5, expected: "color-mix(in oklab, var(--destructive) 50%, var(--primary))" },
    { t: 1, expected: "color-mix(in oklab, var(--destructive) 100%, var(--primary))" },
    { t: 2, expected: "color-mix(in oklab, var(--destructive) 100%, var(--primary))" },
  ])("t $t", ({ t, expected }) => {
    expect(ringColor(t)).toBe(expected);
  });
});
