import { describe, expect, test } from "bun:test";

import { ROW_CAP, dropLast, toggleValue, unknownOf, visibleRows } from "@agent-harness/app/features/pickers/Select";

// The pure part of the entity picker: toggling, the names the list lacks, and the rows a search leaves under the cap.

describe("the entity picker's pure helpers", () => {
  test.each([
    [["a"], "b", ["a", "b"]],
    [["a", "b"], "a", ["b"]],
    [[], "a", ["a"]],
  ])("toggling %j on %s gives %j", (values, id, expected) => {
    expect(toggleValue(values, id)).toEqual(expected);
  });

  test("dropLast removes the last name and leaves an empty value empty", () => {
    expect(dropLast(["a", "b"])).toEqual(["a"]);
    expect(dropLast([])).toEqual([]);
  });

  test.each([
    [["a", "ghost"], true, ["ghost"]],
    [["a", "ghost"], false, []],
    [["a"], true, []],
  ])("the unknown of %j with allowUnknown %s is %j", (values, allow, expected) => {
    expect(unknownOf(values, ["a", "b"], allow)).toEqual(expected);
  });

  const rows = Array.from({ length: ROW_CAP + 20 }, (_, index) => ({ id: `r${index}`, searchText: `Row number ${index} alpha` }));
  test.each([
    ["", ROW_CAP, true],
    ["  ", ROW_CAP, true],
    ["NUMBER 12", 2, false],
    ["number 119", 1, false],
    ["nothing", 0, false],
  ])("the query %j shows %i rows and more=%s", (query, shown, more) => {
    const out = visibleRows(rows, query);
    expect(out.more).toBe(more);
    expect(out.rows.length).toBe(shown);
  });

  test("every word of the query must match, in any order, ignoring case", () => {
    expect(visibleRows(rows, "ALPHA 5").rows.some((row) => row.id === "r5")).toBe(true);
    expect(visibleRows(rows, "alpha zzz").rows).toEqual([]);
  });
});
