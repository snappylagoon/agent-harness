import { describe, expect, test } from "bun:test";

import { Axis, SlotLabel } from "@agent-harness/app/features/layout/Constants";
import type { DockTree } from "@agent-harness/app/features/layout/Layout";
import { groupRects, groupsAtSlot, slotsOf } from "@agent-harness/app/features/layout/SlotLabels";
import type { GroupRect } from "@agent-harness/app/features/layout/SlotLabels";

// Derived slot labels (pure): the 3 x 3 grid over the layout, from the group rectangles; never saved.

const r = (id: string, x: number, y: number, w: number, h: number): GroupRect => ({ id, x, y, w, h });
const labels = (rects: readonly GroupRect[]): Record<string, string> => Object.fromEntries(slotsOf(rects));

describe("slotsOf by number of groups", () => {
  test.each([
    ["one group", [r("a", 0, 0, 1, 1)], { a: "c" }],
    ["two side by side", [r("a", 0, 0, 0.5, 1), r("b", 0.5, 0, 0.5, 1)], { a: "ml", b: "mr" }],
    ["two stacked", [r("a", 0, 0, 1, 0.5), r("b", 0, 0.5, 1, 0.5)], { a: "tc", b: "bc" }],
    ["three in a row", [r("a", 0, 0, 1 / 3, 1), r("b", 1 / 3, 0, 1 / 3, 1), r("c", 2 / 3, 0, 1 / 3, 1)], { a: "ml", b: "c", c: "mr" }],
    ["main left, two stacked right", [r("a", 0, 0, 0.6, 1), r("b", 0.6, 0, 0.4, 0.5), r("c", 0.6, 0.5, 0.4, 0.5)], { a: "ml", b: "tr", c: "br" }],
    ["a 2 x 2 grid", [r("a", 0, 0, 0.5, 0.5), r("b", 0.5, 0, 0.5, 0.5), r("c", 0, 0.5, 0.5, 0.5), r("d", 0.5, 0.5, 0.5, 0.5)], { a: "tl", b: "tr", c: "bl", d: "br" }],
    ["a 2 x 2 grid and a full-width bar below", [r("a", 0, 0, 0.5, 0.4), r("b", 0.5, 0, 0.5, 0.4), r("c", 0, 0.4, 0.5, 0.3), r("d", 0.5, 0.4, 0.5, 0.3), r("e", 0, 0.7, 1, 0.3)], { a: "tl", b: "tr", c: "ml", d: "mr", e: "bc" }],
    ["a plus: four around a centre", [r("t", 1 / 3, 0, 1 / 3, 1 / 3), r("l", 0, 1 / 3, 1 / 3, 1 / 3), r("m", 1 / 3, 1 / 3, 1 / 3, 1 / 3), r("rt", 2 / 3, 1 / 3, 1 / 3, 1 / 3), r("b", 1 / 3, 2 / 3, 1 / 3, 1 / 3)], { t: "tc", l: "ml", m: "c", rt: "mr", b: "bc" }],
  ])("%s", (_name, rects, expected) => {
    expect(labels(rects)).toEqual(expected);
  });
});

describe("slotsOf on odd input", () => {
  test.each([
    ["no rectangles", [], {}],
    ["the same size in pixels as in shares", [r("a", 100, 40, 300, 200), r("b", 400, 40, 300, 200)], { a: "ml", b: "mr" }],
    ["overlapping rectangles share a slot", [r("a", 0, 0, 1, 1), r("b", 0.25, 0.25, 0.5, 0.5)], { a: "c", b: "c" }],
    ["a zero-width rectangle", [r("a", 0, 0, 0, 1), r("b", 0, 0, 1, 1)], { a: "ml", b: "c" }],
    ["all rectangles degenerate", [r("a", 5, 5, 0, 0), r("b", 5, 5, 0, 0)], { a: "c", b: "c" }],
    ["a negative size counts as none", [r("a", 0, 0, -4, 1), r("b", 0, 0, 1, 1)], { a: "ml", b: "c" }],
    ["a non-finite rectangle is left out", [r("a", Number.NaN, 0, 1, 1), r("b", 0, 0, 1, 1)], { b: "c" }],
    ["a centre on a border goes to the later cell", [r("a", 0, 0, 2 / 3, 1), r("b", 2 / 3, 0, 1 / 3, 1)], { a: "c", b: "mr" }],
  ])("%s", (_name, rects, expected) => {
    expect(labels(rects)).toEqual(expected);
  });

  test("the input is not changed and the labels are the closed list", () => {
    const rects = [r("a", 0, 0, 0.5, 1), r("b", 0.5, 0, 0.5, 1)];
    const copy = JSON.parse(JSON.stringify(rects));
    expect([...slotsOf(rects).values()].every((one) => (Object.values(SlotLabel) as string[]).includes(one))).toBe(true);
    expect(rects).toEqual(copy);
  });
});

describe("groupsAtSlot", () => {
  const stack = [r("a", 0, 0, 1, 1), r("b", 0.3, 0.3, 0.4, 0.4), r("c", 0.6, 0.6, 0.1, 0.1)];
  test.each([
    ["the nearest first, a tie by input order", stack, SlotLabel.Centre, ["a", "b", "c"]],
    ["a tie keeps the input order", [r("x", 0, 0, 1, 1), r("y", 0, 0, 1, 1)], SlotLabel.Centre, ["x", "y"]],
    ["an empty slot", stack, SlotLabel.TopLeft, []],
  ])("%s", (_name, rects, slot, expected) => {
    expect(groupsAtSlot(rects, slot)).toEqual(expected);
  });
});

describe("groupRects", () => {
  const group = (id: string): DockTree => ({ type: "group", id, tabs: [id], active: id });
  test("a split gives its children their shares; a bad sizes list falls back to equal", () => {
    const tree: DockTree = { type: "split", direction: Axis.Row, sizes: [0.6, 0.4], children: [group("a"), { type: "split", direction: Axis.Column, sizes: [1], children: [group("b"), group("c")] }] };
    const rects = groupRects(tree);
    expect(rects.map((one) => one.id)).toEqual(["a", "b", "c"]);
    expect(rects[0]).toEqual(r("a", 0, 0, 0.6, 1));
    expect(rects[1]?.x).toBeCloseTo(0.6);
    expect(rects[1]?.h).toBeCloseTo(0.5);
    expect(rects[2]?.y).toBeCloseTo(0.5);
    expect(labels(rects)).toEqual({ a: "ml", b: "tr", c: "br" });
  });
});
