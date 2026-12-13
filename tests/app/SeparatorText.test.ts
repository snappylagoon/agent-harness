import { describe, expect, test } from "bun:test";

import { dayText, gapText, separatorLabel } from "@agent-harness/app/features/chat/SeparatorText";

const name = (address: string): string => address.split(":")[1] ?? address;

describe("the words of a separator", () => {
  test.each([
    ["2026-12-05", "Saturday 5 December 2026"],
    ["2027-01-02", "Saturday 2 January 2027"],
    ["not a day", "not a day"],
  ])("the day %s reads %s", (day, text) => {
    expect(dayText(day)).toBe(text);
  });

  test.each([
    [1, "next day"],
    [3, "3 days later"],
  ])("a gap of %i days reads %s", (days, text) => {
    expect(gapText(days)).toBe(text);
  });

  test.each([
    [{ kind: "settings_changed", model: { from: "p:a", to: "p:b" }, reasoning: null }, "Model changed: a to b"],
    [{ kind: "settings_changed", model: null, reasoning: { from: "xhigh", to: null } }, "Reasoning: Extra High to Default"],
    [{ kind: "settings_changed", model: { from: "p:a", to: "p:b" }, reasoning: { from: "high", to: "low" } }, "Model changed: a to b · Reasoning: High to Low"],
    [{ kind: "day_gap", fromDay: "2026-12-02", toDay: "2026-12-05", days: 3 }, "Saturday 5 December 2026 (3 days later)"],
  ] as const)("%o reads %s", (separator, text) => {
    expect(separatorLabel(separator as never, name)).toBe(text);
  });
});
