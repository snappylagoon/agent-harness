import { describe, expect, test } from "bun:test";

import { formatRelative } from "@agent-harness/app/lib/Format";

const NOW = Date.parse("2026-05-10T12:00:00Z");
const ago = (seconds: number): string => new Date(NOW - seconds * 1000).toISOString();

describe("formatRelative", () => {
  test.each([
    [ago(5), "5 seconds ago"],
    [ago(60 * 5), "5 minutes ago"],
    [ago(3600 * 2), "2 hours ago"],
    [ago(86_400), "yesterday"],
    [ago(86_400 * 3), "3 days ago"],
    [ago(86_400 * 90), "3 months ago"],
    [ago(-3600 * 3), "in 3 hours"],
    ["not a date", "-"],
  ])("%s reads %s", (iso, text) => {
    expect(formatRelative(iso, NOW)).toBe(text);
  });
});
