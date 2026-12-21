import { expect, test } from "bun:test";
import { labelsOf, matchesLabels, toggleLabel } from "@agent-harness/app/features/labels/Model";

const labels = [{ id: "red", name: "review", color: "#ff0000", categoryId: "workflow" }, { id: "blue", name: "release", color: null }];
const assignments = [{ targetId: "one", labelId: "red" }, { targetId: "two", labelId: "blue" }, { targetId: "one", labelId: "deleted" }];

test.each([
  ["", "", true],
  ["red", "REVIEW docs", true],
  ["blue", "docs", false],
  ["workflow", "docs", true],
  ["", "release", false],
  ["", "review missing", false],
] as const)("label filter %s and search %s intersect", (filter, query, expected) => {
  expect(matchesLabels("one", filter, query, labels, assignments, "docs")).toBe(expected);
});

test("assignments belong to their target and deleted labels disappear", () => {
  expect(labelsOf("one", labels, assignments)).toEqual([labels[0]!]);
});

test.each([[[], ["red"]], [["red", "blue"], ["blue"]]] as const)("toggling changes only the draft", (start, expected) => {
  const before = [...start];
  expect(toggleLabel(start, "red")).toEqual([...expected]);
  expect([...start]).toEqual(before);
});
