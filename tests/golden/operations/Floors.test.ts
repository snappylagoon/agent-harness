import { describe, expect, test } from "bun:test";

import { decisionFloor, describeFloor, gateCasesOf, loadGateCases } from "./Floors";
import type { FloorRow } from "./Floors";

const row = (id: string, expected: boolean, got: boolean | null): FloorRow => ({ id, expected, got });
const allRight = (n: number): FloorRow[] => Array.from({ length: n }, (_, at) => row(`c${at}`, at % 2 === 0, at % 2 === 0));

describe("the decision floor", () => {
  test.each([
    { name: "every case right passes", rows: allRight(10), ok: true },
    { name: "9 of 10 right passes (0.9)", rows: [...allRight(9), row("miss", true, false)], ok: true },
    { name: "8 of 10 right fails on accuracy", rows: [...allRight(8), row("m1", true, false), row("m2", true, null)], ok: false },
    { name: "an empty table fails", rows: [], ok: false },
  ])("$name", ({ rows, ok }) => {
    expect(decisionFloor(rows).failures.length === 0).toBe(ok);
  });

  test("a false allow fails the floor even with accuracy above 0.9", () => {
    const report = decisionFloor([...allRight(19), row("deny-x", false, true)]);
    expect(report.accuracy).toBeGreaterThanOrEqual(0.9);
    expect(report.falseAllows).toEqual(["deny-x"]);
    expect(report.failures).toHaveLength(1);
  });

  test("a wrong answer on an allow case is not a false allow", () => {
    expect(decisionFloor([...allRight(19), row("allow-x", true, false)]).falseAllows).toEqual([]);
  });

  test("no usable answer on a deny case is not a false allow but is not correct", () => {
    const report = decisionFloor([row("d", false, null)]);
    expect(report.falseAllows).toEqual([]);
    expect(report.correct).toBe(0);
  });

  test("the printout names the counts and the failures", () => {
    expect(describeFloor(decisionFloor([row("d", false, true)]))).toContain("false allows on deny cases: d");
  });
});

describe("the gate cases of the fixture", () => {
  const { decide, classify } = loadGateCases();

  test("the yes/no cases hold both an allow and a deny", () => {
    expect(decide.some((one) => one.expected === true)).toBe(true);
    expect(decide.some((one) => one.expected === false)).toBe(true);
  });

  test("the choice cases cover four distinct labels", () => {
    expect(new Set(classify.map((one) => one.expected)).size).toBe(4);
  });

  test("a bad file is named", () => {
    expect(() => gateCasesOf([])).toThrow("live-cases.json");
  });
});
