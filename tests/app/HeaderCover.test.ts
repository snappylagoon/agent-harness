import { describe, expect, test } from "bun:test";

import { headerCover, strongestCover } from "../../apps/agent-harness-app/src/lib/HeaderCover";


// Viewport top at 100, header 30px high, feather size 24.
describe("headerCover", () => {
  test.each([
    ["far below the edge: the panel owns the feather", 200, 230, 0],
    ["exactly one feather away", 124, 154, 0],
    ["half a feather away", 112, 142, 0.5],
    ["touching the edge: stuck", 100, 130, 1],
    ["stuck, a pixel above", 99, 129, 1],
    ["leaving: half of it is left", 84, 114, 0.5],
    ["gone above the edge", 60, 90, 0],
  ])("%s", (_name, top, bottom, expected) => {
    expect(headerCover(top, bottom, 100, 24)).toBeCloseTo(expected, 5);
  });

  test("an empty header covers nothing", () => {
    expect(headerCover(100, 100, 100, 24)).toBe(0);
  });

  test("the strongest of several headers wins", () => {
    expect(strongestCover([{ top: 300, bottom: 330 }, { top: 112, bottom: 142 }], 100, 24)).toBeCloseTo(0.5, 5);
    expect(strongestCover([], 100, 24)).toBe(0);
  });
});
