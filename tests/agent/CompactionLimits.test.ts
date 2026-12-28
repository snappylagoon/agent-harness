import { describe, expect, test } from "bun:test";

import { compactionLimits, compactionSizesProblem, CompactTriggerMode as M } from "@agent-harness/agent/default/compaction/Budget";

describe("compaction limits", () => {
  test.each([
    // window, reply, mode, ratio, tokens -> trigger, hardLimit, reserve, reply
    [16_000, 2_000, M.Window, 0.95, null, 11_600, 12_400, 1_600, 2_000],
    [200_000, 8_000, M.Window, 0.95, null, 167_500, 177_500, 14_500, 8_000],
    [1_000_000, 64_000, M.Window, 0.95, null, 871_500, 921_500, 14_500, 64_000],
    [16_000, 32_000, M.Window, 0.95, null, 6_000, 6_800, 1_600, 7_600],
    [16_000, 32_000, M.Window, 0.4, null, 4_000, 11_200, 1_600, 3_200],
    [16_000, 2_000, M.EveryTokens, 0.95, 8_000, 8_000, 12_400, 1_600, 2_000],
    [16_000, 2_000, M.EveryTokens, 0.95, 50_000, 12_400, 12_400, 1_600, 2_000],
    [200_000, 8_000, M.EveryTokens, 0.95, 32_000, 50_000, 177_500, 14_500, 8_000],
  ])("window %d reply %d %s ratio %d tokens %p", (window, reply, mode, ratio, tokens, trigger, hardLimit, reserve, capped) => {
    expect(compactionLimits({ window, reply, trigger_mode: mode, trigger_ratio: ratio, trigger_tokens: tokens })).toEqual({
      trigger,
      hardLimit,
      reserve,
      reply: capped,
    });
  });

  test.each([
    ["every_tokens without tokens", { trigger_mode: M.EveryTokens }, "trigger_tokens"],
    ["ratio over 1", { trigger_ratio: 1.2 }, "trigger_ratio"],
    ["no window", { window: 0 }, "positive"],
  ])("rejects %s", (_name, change, message) => {
    const base = { window: 16_000, reply: 2_000, trigger_mode: M.Window, trigger_ratio: 0.95 };
    expect(() => compactionLimits({ ...base, ...change })).toThrow(message);
  });

  test.each([
    [3_000, 1_500, true],
    [7_000, 1_700, true],
    [7_000, 1_701, false],
    [11_600, 0, false],
  ])("recent %d + block %d under a trigger of 11600: accepted %p", (recent_tokens, block_max_tokens, accepted) => {
    expect(compactionSizesProblem(11_600, { recent_tokens, block_max_tokens }) === null).toBe(accepted);
  });
});
