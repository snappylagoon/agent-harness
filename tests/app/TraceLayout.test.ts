import { describe, expect, test } from "bun:test";

import { CallPlacement, MIN_BAR_PERCENT, TraceMarker, otherRows, traceRows } from "@agent-harness/app/features/inspect/TraceLayout";
import type { TraceTurn } from "@agent-harness/app/features/inspect/TraceLayout";

type Step = TraceTurn["steps"][number];
type Call = Step["calls"][number];

const T0 = Date.parse("2026-01-01T00:00:00.000Z");
const at = (ms: number): string => new Date(T0 + ms).toISOString();
const call = (from: number | null, to: number | null, toolName = "lookup"): Call => ({ toolName, startedAt: from === null ? null : at(from), endedAt: to === null ? null : at(to), outcome: "ok", argumentBytes: 1 });
const step = (n: number, patch: Partial<Step> = {}): Step => ({
  step: n, messageId: `m${n}`, purpose: "turn", at: at(n * 100), model: "demo:fast", provider: "demo", stopReason: "end_turn", latencyMs: null,
  inputTokens: 10, cacheReadTokens: 4, cacheWriteTokens: 0, outputTokens: 2, costUsd: "0.0004", components: [], promptDigest: null, calls: [], ...patch,
});
const turn = (steps: Step[], patch: Partial<TraceTurn> = {}): TraceTurn => ({ id: "t1", state: "ended", model: "demo:fast", startedAt: at(0), endedAt: at(1000), durationMs: 1000, tokens: 12, costUsd: "0.0004", steps, otherCalls: [], totalCostUsd: "0.0004", unpricedCalls: 0, breakdown: [], ...patch });
const other = (atMs: number, category: TraceTurn["otherCalls"][number]["category"] = "memory"): TraceTurn["otherCalls"][number] => ({
  messageId: `o${atMs}`, purpose: "memory.extract", category, part: null, kind: "chat", model: "demo:fast", provider: "demo", calls: 1, unpricedCalls: 0,
  inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: "0", at: at(atMs), latencyMs: 100,
});

describe("traceRows bars", () => {
  test.each([
    ["a model call of known latency starts at the turn start", turn([step(1, { latencyMs: 250 })]), { offsetPct: 0, widthPct: 25 }],
    ["a model call without latency lasts until its first tool call", turn([step(1, { calls: [call(400, 500)] })]), { offsetPct: 0, widthPct: 40 }],
    ["a bar past the window is clamped", turn([step(1, { latencyMs: 5000 })]), { offsetPct: 0, widthPct: 100 }],
    ["a bar thinner than the minimum stays visible", turn([step(1, { latencyMs: 1 })]), { offsetPct: 0, widthPct: MIN_BAR_PERCENT }],
  ])("%s", (_name, one, bar) => {
    expect(traceRows(one)[0]!.modelBar).toEqual(bar);
  });

  test("a second model call starts where the last tool call of the step before ended", () => {
    const rows = traceRows(turn([step(1, { calls: [call(100, 300), call(100, 500)] }), step(2, { latencyMs: 200 })]));
    expect(rows[1]!.modelBar).toEqual({ offsetPct: 50, widthPct: 20 });
  });

  test.each([
    ["offset and width of a tool call", call(200, 600), { offsetPct: 20, widthPct: 40 }],
    ["a tool call that starts before the window", call(-500, 100), { offsetPct: 0, widthPct: 10 }],
    ["a tool call with null timestamps", call(null, null), { offsetPct: null, widthPct: null }],
  ])("%s", (_name, one, bar) => {
    const { toolBars } = traceRows(turn([step(1, { calls: [one] })]))[0]!;
    expect(toolBars[0]).toMatchObject({ ...bar, toolName: "lookup", outcome: "ok" });
  });
});

describe("traceRows window", () => {
  test("a turn without an end uses the span of its calls", () => {
    const rows = traceRows(turn([step(1, { calls: [call(0, 200), call(100, 400)] })], { startedAt: null, endedAt: null }));
    expect(rows[0]!.toolBars.map((bar) => bar.offsetPct)).toEqual([0, 25]);
  });

  test.each([
    ["no timestamps at all", turn([step(1, { calls: [call(null, null)] })], { startedAt: null, endedAt: null })],
    ["a zero-width window", turn([step(1, { latencyMs: 10, calls: [call(0, 0)] })], { endedAt: at(0) })],
  ])("%s gives bars with no position, never NaN", (_name, one) => {
    const row = traceRows(one)[0]!;
    expect([row.modelBar, ...row.toolBars].every((bar) => bar.offsetPct === null && bar.widthPct === null)).toBe(true);
  });
});

describe("traceRows markers", () => {
  test.each([
    ["the first step carries none", [null, null], [[], []]],
    ["a changed digest marks the step", ["a", "b"], [[], [TraceMarker.PromptChange]]],
    ["a repeated digest marks nothing", ["a", "a"], [[], []]],
    ["a null digest is ignored and compared with the nearest earlier one", ["a", null, "a", "b"], [[], [], [], [TraceMarker.PromptChange]]],
  ])("%s", (_name, digests, expected) => {
    const rows = traceRows(turn(digests.map((digest, at) => step(at + 1, { promptDigest: digest }))));
    expect(rows.map((row) => row.markers)).toEqual(expected);
  });

  test("a compaction call marks the step after it", () => {
    const rows = traceRows(turn([step(1), step(2)], { otherCalls: [other(150, "compaction")] }));
    expect(rows.map((row) => row.markers)).toEqual([[], [TraceMarker.Compaction]]);
  });

  test("the row carries the numbers of the step", () => {
    expect(traceRows(turn([step(1)]))[0]).toMatchObject({ step: 1, model: "demo:fast", stopReason: "end_turn", inputTokens: 10, cachedTokens: 4, outputTokens: 2, costUsd: "0.0004" });
  });
});

test.each([
  ["inside the turn", 600, CallPlacement.Within, { offsetPct: 50, widthPct: 10 }],
  ["after the turn has no bar", 5000, CallPlacement.After, { offsetPct: null, widthPct: null }],
  ["before the turn has no bar", -5000, CallPlacement.Before, { offsetPct: null, widthPct: null }],
])("a call beside the steps %s", (_name, atMs, placement, bar) => {
  expect(otherRows(turn([], { otherCalls: [other(atMs)] }))[0]).toMatchObject({ placement, bar });
});
