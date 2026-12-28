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

  test.each([
    ["every_tokens without trigger_tokens", { trigger_mode: "every_tokens" }, false],
    ["every_tokens with trigger_tokens", { trigger_mode: "every_tokens", trigger_tokens: 8000 }, true],
    ["every_tokens with no free space left", { trigger_mode: "every_tokens", trigger_tokens: 8000, recent_tokens: 6000, block_max_tokens: 2000 }, false],
    ["trigger_tokens alone", { trigger_tokens: 8000 }, true],
    ["a trigger_ratio below the range", { trigger_ratio: 0.29 }, false],
    ["a trigger_ratio above the range", { trigger_ratio: 0.96 }, false],
    ["an unknown trigger_mode", { trigger_mode: "every_turns" }, false],
  ] as const)("trigger settings: %s", (_name, options, ok) => {
    expect(CompactionOptionsSchema.safeParse(options).success).toBe(ok);
  });

  test("apply_checkpoints stays absent when not given", () => {
    expect("apply_checkpoints" in CompactionOptionsSchema.parse({})).toBe(false);
  });

  test("the compaction schema refuses an unknown apply_checkpoints", () => {
    expect(CompactionOptionsSchema.safeParse({ apply_checkpoints: "always" }).success).toBe(false);
  });
});
