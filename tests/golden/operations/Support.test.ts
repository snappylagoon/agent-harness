import { describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { GOLDEN_CALLER, configureSessionType, goldenName, isLive, pollUntil, staleError, usageLine } from "./Support";

describe("isLive", () => {
  test.each([
    ["1", true],
    ["0", false],
    ["true", false],
    [undefined, false],
  ])("LIVE=%s is %s", (value, expected) => {
    expect(isLive({ LIVE: value })).toBe(expected);
  });
});

describe("names", () => {
  test("a golden test names its folder and processes <name>-golden-<id> in lower case", () => {
    expect(goldenName("G02")).toBe(`${HARNESS_NAME}-golden-g02`);
  });

  test("the stale error carries the STALE prefix and the step", () => {
    expect(staleError("the turn ends", 5).message).toBe("STALE: the turn ends: not done in 5 ms");
  });

  test("the usage line has the id, the name, tokens and cost", () => {
    expect(usageLine("G02", "auto", { tokens: 12, costUsd: "0.000100", unpricedTurns: 0 })).toBe("golden G02 auto: tokens=12 cost_usd=0.000100 unpriced_turns=0\n");
  });
});

describe("pollUntil", () => {
  test("returns what the probe answers once it answers", async () => {
    let calls = 0;
    const got = await pollUntil("a probe", async () => (++calls < 3 ? null : "done"), { timeoutMs: 1_000, intervalMs: 1 });
    expect(got).toBe("done");
    expect(calls).toBe(3);
  });

  test("a probe that never answers ends with STALE and the step", async () => {
    await expect(pollUntil("never", async () => false, { timeoutMs: 20, intervalMs: 5 })).rejects.toThrow("STALE: never");
  });
});

describe("configureSessionType", () => {
  function recorder(): { calls: Record<string, unknown>[]; golden: Parameters<typeof configureSessionType>[0] } {
    const calls: Record<string, unknown>[] = [];
    const host = { updateSessionTypeSettings: async (input: Record<string, unknown>) => void calls.push(input) };
    return { calls, golden: { host: host as never, caller: GOLDEN_CALLER } };
  }

  test("named aspects become their golden settings on the chat type", async () => {
    const { calls, golden } = recorder();
    await configureSessionType(golden, ["title"]);
    expect(calls).toEqual([{ caller: GOLDEN_CALLER, code: "chat", config: { operations: { title: { enabled: true } } } }]);
  });

  test("settings written by hand go through as they are, for the type named", async () => {
    const { calls, golden } = recorder();
    await configureSessionType(golden, { title: { enabled: false } }, "other");
    expect(calls).toEqual([{ caller: GOLDEN_CALLER, code: "other", config: { operations: { title: { enabled: false } } } }]);
  });
});
