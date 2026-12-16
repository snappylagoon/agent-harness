import { describe, expect, test } from "bun:test";

import { problemsOf } from "../../scripts/TaskFolderGeometry";
import type { BoxMeasure, ChipMeasure, ExternalMeasure } from "../../scripts/TaskFolderGeometry";

// The rules of the task folder geometry proof (`scripts/TaskFolderGeometry.ts`), on measures made by hand: no browser here.

const box = (over: Partial<BoxMeasure> = {}): BoxMeasure => ({ kind: "box", name: "row", height: 40, want: 40, overflow: 0, ...over });
const chip = (over: Partial<ChipMeasure> = {}): ChipMeasure => ({ kind: "chip", name: "chip", state: "folder", rowOverflow: 0, rowSpread: 4, chipOutside: 0, chipHeight: 24, labelHeight: 20, labelLine: 20, ...over });

const external = (over: Partial<ExternalMeasure> = {}): ExternalMeasure => ({ kind: "external", name: "external row", height: 40, want: 40, overflow: 0, buttons: 0, badgeInside: true, ...over });

describe("problemsOf, boxes", () => {
  test.each([
    ["a row at the token", box(), 0],
    ["a row within the 1px tolerance", box({ height: 40.8 }), 0],
    ["a row too tall", box({ height: 48 }), 1],
    ["a control too short", box({ height: 28, want: 32 }), 1],
    ["a row that overflows", box({ overflow: 12 }), 1],
    ["a row with no overflow measure", box({ overflow: null }), 0],
    ["a row wrong in height and overflow", box({ height: 56, overflow: 9 }), 2],
  ])("%s", (_name, measure, count) => {
    expect(problemsOf([measure])).toHaveLength(count);
  });
});

describe("problemsOf, the composer chip", () => {
  test.each([
    ["one row, chip inside", chip(), 0],
    ["no chip", chip({ state: null }), 1],
    ["the footer overflows", chip({ rowOverflow: 8 }), 1],
    ["a child on a second row", chip({ rowSpread: 30 }), 1],
    ["the chip sticks out of the row", chip({ chipOutside: 12 }), 1],
    ["the chip text wraps", chip({ labelHeight: 40 }), 1],
    ["the label is hidden (icon only)", chip({ labelHeight: 0, labelLine: 1 }), 0],
  ])("%s", (_name, measure, count) => {
    expect(problemsOf([measure])).toHaveLength(count);
  });
});

describe("problemsOf, the external worktree rows", () => {
  test.each([
    ["a read-only row at the token", external(), 0],
    ["the row overflows", external({ overflow: 9 }), 1],
    ["the row has a button", external({ buttons: 1 }), 1],
    ["no badge in the row", external({ badgeInside: false }), 1],
    ["the row is too tall", external({ height: 56 }), 1],
  ])("%s", (_name, measure, count) => {
    expect(problemsOf([measure])).toHaveLength(count);
  });
});

test("problemsOf has no problem for no measure", () => {
  expect(problemsOf([])).toEqual([]);
});
