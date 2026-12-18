import { describe, expect, test } from "bun:test";

import { CASES } from "./cases";
import { belowFloor, floorsFrom } from "./Floors";
import { STORED_FLOORS } from "./Floors.stored";
import { runEval } from "./Runner";
import { SCRIPTED_PIPELINE } from "./ScriptedModel";
import { EvalGroup, EvalKind, EvalStage } from "./Types";
import type { EvalFunnel } from "./Types";

const funnel = runEval(CASES, SCRIPTED_PIPELINE);
const byId = new Map(funnel.rows.map((r) => [r.id, r]));

describe("each Flag case is lost where the script says", () => {
  const rows: readonly (readonly [string, EvalStage | null])[] = [
    ["off_by_one_flag", null],
    ["null_deref_flag", EvalStage.Found],
    ["wrong_operator_flag", EvalStage.BlockedGate],
    ["sql_concat_flag", null],
    ["path_traversal_flag", null],
    ["unawaited_write_flag", null],
    ["shared_counter_flag", EvalStage.Anchored],
    ["deleted_guard_flag", EvalStage.SurvivedFilter],
    ["context_bug_flag", EvalStage.SurvivedVerify],
  ];
  test.each(rows)("%s", (id, lostAt) => {
    expect(byId.get(id)?.lostAt).toBe(lostAt);
  });
  test("the table names every Flag case", () => {
    expect(rows.length).toBe(funnel.totals.flagCases);
  });
});

describe("Clean twins are not blocked", () => {
  test("no false positive", () => {
    expect(funnel.rows.filter((r) => r.falsePositive).map((r) => r.id)).toEqual([]);
  });
});

describe("floors", () => {
  const synthetic = (stage: number, falsePositives: number): EvalFunnel => ({
    rows: [],
    totals: { flagCases: 9, cleanCases: 9, falsePositives, stages: { found: stage, anchored: stage, survived_filter: stage, survived_verify: stage, blocked_gate: stage } },
  });
  test("the funnel holds the stored floors", () => {
    expect(belowFloor(funnel, STORED_FLOORS)).toEqual([]);
  });
  test("two equal runs give the floors of one", () => {
    expect(floorsFrom([funnel, funnel])).toEqual(STORED_FLOORS);
  });
  test("two different runs give the minimum per stage and the maximum of false positives", () => {
    expect(floorsFrom([synthetic(7, 0), synthetic(5, 2)])).toEqual({ stages: { found: 5, anchored: 5, survived_filter: 5, survived_verify: 5, blocked_gate: 5 }, falsePositives: 2 });
  });
  test("a dropped stage is reported", () => {
    const dropped = { ...funnel, totals: { ...funnel.totals, stages: { ...funnel.totals.stages, [EvalStage.BlockedGate]: 3 } } };
    expect(belowFloor(dropped, STORED_FLOORS)).toHaveLength(1);
  });
  test("a risen false-positive count is reported", () => {
    expect(belowFloor({ ...funnel, totals: { ...funnel.totals, falsePositives: 1 } }, STORED_FLOORS)).toHaveLength(1);
  });
});

describe("the case set", () => {
  const pairs = Map.groupBy(CASES, (c) => c.pairId);
  test("every pair has one Flag and one Clean", () => {
    for (const [, members] of pairs) expect(members.map((c) => c.kind).sort()).toEqual([EvalKind.Clean, EvalKind.Flag]);
  });
  test("there are at least 8 pairs", () => {
    expect(pairs.size).toBeGreaterThanOrEqual(8);
  });
  test("the groups cover every EvalGroup", () => {
    expect(new Set(CASES.map((c) => c.group))).toEqual(new Set(Object.values(EvalGroup)));
  });
  test("case ids are unique", () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
  });
});

describe("the runner", () => {
  test("is synchronous and deterministic", () => {
    const again = runEval(CASES, SCRIPTED_PIPELINE);
    expect(again).not.toBeInstanceOf(Promise);
    expect(again).toEqual(funnel);
  });
});
