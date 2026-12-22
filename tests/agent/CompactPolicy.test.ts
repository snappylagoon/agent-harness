import { describe, expect, test } from "bun:test";

import { APPLY_CHECKPOINTS } from "@agent-harness/core";
import {
  CADENCE_MIN_TURNS,
  CADENCE_STEP_TURNS,
  CHECKPOINT_DECISION,
  quantizedCoverTurns,
  shouldApplyCheckpoint,
} from "@agent-harness/agent/default/nodes/CompactPolicy";

const D = CHECKPOINT_DECISION;
const P = APPLY_CHECKPOINTS;

describe("quantizedCoverTurns rounds down to a step", () => {
  test.each([
    [0, 2, 0],
    [3, 2, 0],
    [4, 2, 4],
    [7, 2, 4],
    [8, 2, 8],
    [9, 2, 8],
    [9, 0, 0],
  ])("%d covered turns, keep %d -> %d", (covered, keep, expected) => {
    expect(quantizedCoverTurns(covered, keep)).toBe(expected);
  });

  test("the constants", () => {
    expect([CADENCE_MIN_TURNS, CADENCE_STEP_TURNS]).toEqual([6, 4]);
  });
});

describe("shouldApplyCheckpoint", () => {
  const base = { policy: P.OnCadence, size: 100, over: 1000, atTurnStart: true, coveredTurns: 8, keepRecentTurns: 2 };
  test.each([
    ["cadence, 5 turns (below 6)", { coveredTurns: 5 }, D.Skip],
    ["cadence, 6 turns quantizes to 4 (below 6)", { coveredTurns: 6 }, D.Skip],
    ["cadence, 7 turns quantizes to 4", { coveredTurns: 7 }, D.Skip],
    ["cadence, 8 turns quantizes to 8", { coveredTurns: 8 }, D.Apply],
    ["cadence, 12 turns", { coveredTurns: 12 }, D.Apply],
    ["cadence, mid-turn never", { atTurnStart: false }, D.Skip],
    ["cadence, over the threshold at turn start", { coveredTurns: 1, size: 2000 }, D.Apply],
    ["on_threshold, under the threshold never", { policy: P.OnThreshold }, D.Skip],
    ["on_threshold, over the threshold", { policy: P.OnThreshold, size: 2000 }, D.Apply],
    ["on_threshold, mid-turn over the threshold", { policy: P.OnThreshold, size: 2000, atTurnStart: false }, D.Skip],
    ["on_threshold, no threshold known", { policy: P.OnThreshold, over: null }, D.Apply],
    ["window safety, on_threshold, mid-turn", { policy: P.OnThreshold, atTurnStart: false, windowAtRisk: true }, D.Apply],
    ["window safety, cadence, mid-turn", { atTurnStart: false, windowAtRisk: true }, D.Apply],
  ])("%s", (_name, change, expected) => {
    expect(shouldApplyCheckpoint({ ...base, ...change })).toBe(expected);
  });
});
