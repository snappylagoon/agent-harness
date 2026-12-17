import { describe, expect, test } from "bun:test";

import { hiddenChips, sidewaysDelta } from "@agent-harness/app/features/models/ChipFit";
import type { ChipBox } from "@agent-harness/app/features/models/ChipFit";

// The pure rules of the single-row chip strip: which chips are cut off (the count of the overflow button), and when the wheel moves the row.

const row = { left: 100, right: 400 };
const box = (id: string, left: number, right: number): ChipBox => ({ id, left, right });

describe("hiddenChips", () => {
  test.each<[what: string, chips: ChipBox[], ids: string[]]>([
    ["all visible", [box("a", 100, 200), box("b", 210, 400)], []],
    ["some hidden on the right", [box("a", 100, 200), box("b", 210, 300), box("c", 310, 410), box("d", 420, 500)], ["c", "d"]],
    ["some hidden on the left", [box("a", 20, 90), box("b", 95, 190), box("c", 200, 300)], ["a", "b"]],
    ["a partly visible chip counts as hidden", [box("a", 90, 200), box("b", 210, 395), box("c", 300, 405)], ["a", "c"]],
    ["both sides", [box("a", 0, 80), box("b", 110, 390), box("c", 420, 500)], ["a", "c"]],
    ["sub-pixel overshoot is still visible", [box("a", 99.5, 200), box("b", 210, 400.5)], []],
    ["no chips", [], []],
  ])("%s", (_what, chips, ids) => {
    const found = hiddenChips(chips, row);
    expect(found.ids).toEqual(ids);
    expect(found.count).toBe(ids.length);
  });
});

describe("sidewaysDelta", () => {
  const wide = { scrollLeft: 100, clientWidth: 300, scrollWidth: 800 };
  test.each<[what: string, wheel: { deltaX: number; deltaY: number }, metrics: typeof wide, delta: number | null]>([
    ["a vertical turn moves the row", { deltaX: 0, deltaY: 100 }, wide, 100],
    ["a vertical turn up moves it back", { deltaX: 0, deltaY: -60 }, wide, -60],
    ["a row that fits is left alone", { deltaX: 0, deltaY: 100 }, { scrollLeft: 0, clientWidth: 300, scrollWidth: 300 }, null],
    ["a sideways turn is native", { deltaX: 80, deltaY: 10 }, wide, null],
    ["at the far right a turn down passes on", { deltaX: 0, deltaY: 100 }, { ...wide, scrollLeft: 500 }, null],
    ["at the far left a turn up passes on", { deltaX: 0, deltaY: -100 }, { ...wide, scrollLeft: 0 }, null],
  ])("%s", (_what, wheel, metrics, delta) => {
    expect(sidewaysDelta(wheel, metrics)).toBe(delta);
  });
});
