import { describe, expect, test } from "bun:test";

import { APPLY_CHECKPOINTS, CompactionOptionsSchema, SessionSummaryOptionsSchema } from "@agent-harness/core/operations/Options";

const FIELDS = [
  ["strategy", "window"],
  ["window_tokens", 1000],
  ["summarize_over_tokens", 5000],
  ["keep_recent_turns", 2],
  ["over_ratio", 0.7],
  ["keep_recent_batches", 3],
  ["apply_checkpoints", "on_cadence"],
] as const;

describe("compaction options", () => {
  test.each(FIELDS)("the summaries session schema refuses %s", (key, value) => {
    expect(SessionSummaryOptionsSchema.safeParse({ [key]: value }).success).toBe(false);
  });

  test.each(FIELDS)("the compaction schema takes %s", (key, value) => {
    expect(CompactionOptionsSchema.parse({ [key]: value })).toEqual({ [key]: value });
  });

  test.each([
    ["an unknown field", { nope: 1 }],
    ["an over_ratio below the range", { over_ratio: 0.1 }],
    ["an over_ratio above the range", { over_ratio: 0.99 }],
  ] as const)("the compaction schema refuses %s", (_name, options) => {
    expect(CompactionOptionsSchema.safeParse(options).success).toBe(false);
  });

  test.each(Object.values(APPLY_CHECKPOINTS))("the compaction schema takes apply_checkpoints %s", (value) => {
    expect(CompactionOptionsSchema.parse({ apply_checkpoints: value })).toEqual({ apply_checkpoints: value });
  });

  test("apply_checkpoints stays absent when not given", () => {
    expect("apply_checkpoints" in CompactionOptionsSchema.parse({})).toBe(false);
  });

  test("the compaction schema refuses an unknown apply_checkpoints", () => {
    expect(CompactionOptionsSchema.safeParse({ apply_checkpoints: "always" }).success).toBe(false);
  });
});
