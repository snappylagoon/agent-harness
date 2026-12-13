import { describe, expect, it } from "bun:test";
import { nextDelay, retrySchedule, WEBHOOK_MAX_ATTEMPTS } from "../../packages/webhooks/src";

describe("webhook retry schedule", () => {
  const table: [number, number][] = [
    [1, 5_000],
    [2, 30_000],
    [3, 300_000],
    [4, 1_800_000],
    [5, 7_200_000],
    [6, 21_600_000],
    [9, 21_600_000],
  ];
  it.each(table)("after attempt %i waits about %i ms, within +-20%", (attempt, base) => {
    expect(nextDelay(attempt, () => 0.5)).toBe(base);
    expect(nextDelay(attempt, () => 0)).toBe(Math.round(base * 0.8));
    expect(nextDelay(attempt, () => 1)).toBe(Math.round(base * 1.2));
  });

  it("has one delay per retry", () => {
    expect(WEBHOOK_MAX_ATTEMPTS).toBe(7);
    expect(retrySchedule(() => 0.5)).toHaveLength(6);
  });
});
