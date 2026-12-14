import { describe, expect, test } from "bun:test";

import { Axis, Direction, EqualizeScope, LayoutPreset, LayoutScopeKind, MAIN_SHARE, MIN_SHARE, PRESET_ORDER, PaneKind, RESIZE_STEP } from "@agent-harness/app/features/layout/Constants";
import { fromDockview, toDockview } from "@agent-harness/app/features/layout/DockviewAdapter";
import { groupsOf, normalize } from "@agent-harness/app/features/layout/Layout";
import type { DockTree, LayoutDoc } from "@agent-harness/app/features/layout/Layout";
import { applyPreset, describePreset, equalize, nextPreset, resizeFocused } from "@agent-harness/app/features/layout/Presets";

// The presets (D13.1), equalize and keyboard resize (D13.2): pure functions over the layout doc.

// Global scope: no project Tasks tab is reconciled into the fixtures (the dockview round trip would add it).
const scope = { kind: LayoutScopeKind.Global, id: "" } as const;
const presets = Object.values(LayoutPreset);
const counts = [1, 2, 3, 4, 5, 6, 7, 8];

const group = (id: string, tabs: string[], active: string | null = tabs[0] ?? null): DockTree => ({ type: "group", id, tabs, active });
const split = (direction: Axis, sizes: number[], ...children: DockTree[]): DockTree => ({ type: "split", direction, sizes, children });
const docOf = (dock: DockTree, active: string | null): LayoutDoc => {
  const ids = groupsOf(dock).flatMap((one) => one.tabs);
  return { v: 1, scope, dock, panes: Object.fromEntries(ids.map((id) => [id, { kind: PaneKind.Chat, sessionId: `s-${id}` }])), active };
};

/** Group `g<i>` holds the tabs `p<i>` (and `p<i>b`, `p<i>c` with `tabs` 3). */
const groups = (n: number, tabs = 1): DockTree[] =>
  Array.from({ length: n }, (_, at) => group(`g${at + 1}`, ["", "b", "c"].slice(0, tabs).map((suffix) => `p${at + 1}${suffix}`)));
const evenSizes = (n: number): number[] => Array.from({ length: n }, () => 1 / n);

const starts: Record<string, (n: number, tabs?: number) => LayoutDoc> = {
  "a row": (n, tabs) => docOf(n === 1 ? (groups(1, tabs)[0] as DockTree) : split(Axis.Row, evenSizes(n), ...groups(n, tabs)), "p1"),
  "a column of uneven sizes": (n, tabs) => docOf(n === 1 ? (groups(1, tabs)[0] as DockTree) : split(Axis.Column, [0.7, ...Array.from({ length: n - 1 }, () => 0.3 / (n - 1))], ...groups(n, tabs)), "p1"),
  "a dirty nested tree": (n, tabs) => docOf(split(Axis.Row, [1, 2], group("e0", []), split(Axis.Column, [3], split(Axis.Row, [1, 1, 1].slice(0, Math.max(n, 1)), ...groups(n, tabs)))), "p1"),
};

/** `r(...)` for a row, `c(...)` for a column, the id for a group. */
const shape = (tree: DockTree): string => (tree.type === "group" ? tree.id : `${tree.direction === Axis.Row ? "r" : "c"}(${tree.children.map(shape).join(",")})`);
const ids = (n: number, from = 1): string[] => Array.from({ length: n - from + 1 }, (_, at) => `g${from + at}`);
const stack = (letter: string, list: string[]): string => (list.length === 1 ? (list[0] as string) : `${letter}(${list.join(",")})`);

const tiled: Record<number, string> = {
  1: "g1",
  2: "r(g1,g2)",
  3: "c(r(g1,g2),g3)",
  4: "c(r(g1,g2),r(g3,g4))",
  5: "c(r(g1,g2,g3),r(g4,g5))",
  6: "c(r(g1,g2,g3),r(g4,g5,g6))",
  7: "c(r(g1,g2,g3),r(g4,g5,g6),g7)",
  8: "c(r(g1,g2,g3),r(g4,g5,g6),r(g7,g8))",
};
const expected = (preset: LayoutPreset, n: number): string => {
  switch (preset) {
    case LayoutPreset.EvenHorizontal:
      return stack("r", ids(n));
    case LayoutPreset.EvenVertical:
      return stack("c", ids(n));
    case LayoutPreset.MainVertical:
      return n === 1 ? "g1" : `r(g1,${stack("c", ids(n, 2))})`;
    case LayoutPreset.MainHorizontal:
      return n === 1 ? "g1" : `c(g1,${stack("r", ids(n, 2))})`;
    case LayoutPreset.Tiled:
      return tiled[n] as string;
  }
};

const splitsOf = (tree: DockTree): DockTree[] => (tree.type === "group" ? [] : [tree, ...tree.children.flatMap(splitsOf)]);
const tabsById = (doc: LayoutDoc): Record<string, readonly string[]> => Object.fromEntries(groupsOf(doc.dock).map((one) => [one.id, one.tabs]));
const sizesOf = (doc: LayoutDoc): number[][] => splitsOf(doc.dock).map((one) => (one.type === "split" ? [...one.sizes] : []));
const activeById = (doc: LayoutDoc): Record<string, string | null> => Object.fromEntries(groupsOf(doc.dock).map((one) => [one.id, one.active]));

/** The doc is a fixed point of `normalize` and of the dockview round trip (sizes compared to 9 places: a rescale may move the last bit). */
function expectValidTree(doc: LayoutDoc): void {
  for (const other of [normalize(doc), fromDockview(toDockview(doc), doc)]) {
    expect(shape(other.dock)).toBe(shape(doc.dock));
    expect(tabsById(other)).toEqual(tabsById(doc));
    sizesOf(other).forEach((sizes, at) => sizes.forEach((size, i) => expect(size).toBeCloseTo(sizesOf(doc)[at]![i]!, 9)));
  }
}
const sum = (list: readonly number[]): number => list.reduce((total, one) => total + one, 0);

describe.each(presets)("applyPreset %s", (preset) => {
  test.each(counts)("%d groups give the expected shape", (n) => {
    expect(shape(applyPreset(starts["a row"]!(n), preset).dock)).toBe(expected(preset, n));
  });

  describe.each(Object.entries(starts))("from %s", (_name, start) => {
    test.each(counts)("%d groups: valid tree, nothing lost, focus kept, repeating is stable", (n) => {
      const before = normalize(start(n, 3));
      const after = applyPreset(start(n, 3), preset);
      for (const one of splitsOf(after.dock)) {
        if (one.type === "split") {
          expect(sum(one.sizes)).toBeCloseTo(1, 9);
          expect(one.children).toHaveLength(one.sizes.length);
          expect(Math.min(...one.sizes)).toBeGreaterThanOrEqual(MIN_SHARE);
        }
      }
      expect(tabsById(after)).toEqual(tabsById(before));
      expect(after.panes).toEqual(before.panes);
      expect(after.active).toBe("p1");
      expect(activeById(after)).toEqual(activeById(before));
      expectValidTree(after);
      expect(applyPreset(after, preset)).toBe(after);
    });
  });
});

describe("applyPreset details", () => {
  const five = (focus: string): LayoutDoc => ({ ...starts["a row"]!(5), active: focus });

  test.each([
    [LayoutPreset.MainVertical, "r(g3,c(g1,g2,g4,g5))"],
    [LayoutPreset.MainHorizontal, "c(g3,r(g1,g2,g4,g5))"],
  ])("%s puts the focused group first and keeps the others in reading order", (preset, want) => {
    const after = applyPreset(five("p3"), preset);
    expect(shape(after.dock)).toBe(want);
    expect(after.active).toBe("p3");
  });

  test.each([LayoutPreset.MainVertical, LayoutPreset.MainHorizontal])("%s gives the main group the main share of its split", (preset) => {
    const root = applyPreset(five("p1"), preset).dock;
    expect(root.type === "split" ? root.sizes[0] : 0).toBeCloseTo(MAIN_SHARE, 9);
  });

  test.each([LayoutPreset.EvenHorizontal, LayoutPreset.EvenVertical, LayoutPreset.Tiled])("%s keeps the reading order", (preset) => {
    const start = docOf(split(Axis.Row, [0.5, 0.5], group("g2", ["b"]), split(Axis.Column, [0.5, 0.5], group("g1", ["a"]), group("g3", ["c"]))), "c");
    expect(groupsOf(applyPreset(start, preset).dock).map((one) => one.id)).toEqual(["g2", "g1", "g3"]);
  });

  test("tabs and the active tab of a group survive", () => {
    const start = docOf(split(Axis.Row, [0.5, 0.5], group("g1", ["a", "b", "c"], "c"), group("g2", ["d", "e"], "e")), "c");
    const after = applyPreset(start, LayoutPreset.Tiled);
    expect(groupsOf(after.dock).map((one) => [one.tabs, one.active])).toEqual([[["a", "b", "c"], "c"], [["d", "e"], "e"]]);
    expect(after.active).toBe("c");
  });

  test.each(presets)("a single group is left alone: %s", (preset) => {
    const one = starts["a row"]!(1, 3);
    expect(applyPreset(one, preset)).toBe(one);
  });

  test("an empty dock is left alone", () => {
    const empty: LayoutDoc = { v: 1, scope, dock: group("g1", []), panes: {}, active: null };
    expect(applyPreset(empty, LayoutPreset.Tiled)).toBe(empty);
  });

  test("a preset over a dirty single group returns it cleaned, not the dirty doc", () => {
    const dirty = docOf(split(Axis.Row, [1], group("g1", ["a"])), "a");
    expect(applyPreset(dirty, LayoutPreset.Tiled).dock).toEqual(group("g1", ["a"]));
  });

  test("another preset after one rebuilds from the new reading order", () => {
    const tiledDoc = applyPreset(starts["a row"]!(4), LayoutPreset.Tiled);
    expect(shape(applyPreset(tiledDoc, LayoutPreset.EvenVertical).dock)).toBe("c(g1,g2,g3,g4)");
  });
});

describe("nextPreset and the label table", () => {
  test.each(PRESET_ORDER.map((one, at) => [one, PRESET_ORDER[(at + 1) % PRESET_ORDER.length] as LayoutPreset] as const))("after %s comes %s", (current, next) => {
    expect(nextPreset(current)).toBe(next);
  });

  test.each([null, undefined, "unknown" as LayoutPreset])("%p starts the cycle", (current) => {
    expect(nextPreset(current)).toBe(PRESET_ORDER[0] as LayoutPreset);
  });

  test("the order lists every preset once and each has its own label", () => {
    expect([...PRESET_ORDER].sort()).toEqual([...presets].sort());
    expect(new Set(presets.map(describePreset)).size).toBe(presets.length);
  });
});

describe("equalize", () => {
  const nested = (focus: string): LayoutDoc => docOf(split(Axis.Row, [0.2, 0.8], group("g1", ["a"]), split(Axis.Column, [0.3, 0.7], group("g2", ["b"]), group("g3", ["c"]))), focus);

  test.each([
    ["focused", "a", EqualizeScope.Focused, [[0.5, 0.5], [0.3, 0.7]]],
    ["focused", "b", EqualizeScope.Focused, [[0.2, 0.8], [0.5, 0.5]]],
    ["all", "a", EqualizeScope.All, [[0.5, 0.5], [0.5, 0.5]]],
  ])("%s scope with %s focused", (_label, focus, scopeKind, want) => {
    const after = equalize(nested(focus), scopeKind);
    sizesOf(after).forEach((sizes, at) => sizes.forEach((size, i) => expect(size).toBeCloseTo(want[at]![i]!, 9)));
    expect(tabsById(after)).toEqual(tabsById(nested(focus)));
    expect(after.active).toBe(focus);
  });

  test.each([EqualizeScope.Focused, EqualizeScope.All])("sizes that are equal already are left alone: %s", (scopeKind) => {
    const even = applyPreset(starts["a row"]!(5), LayoutPreset.Tiled);
    expect(equalize(even, scopeKind)).toBe(even);
  });

  test("a single group is left alone", () => {
    const one = starts["a row"]!(1);
    expect(equalize(one, EqualizeScope.All)).toBe(one);
  });

  test("the result is a valid tree", () => {
    const after = equalize(nested("a"), EqualizeScope.All);
    expectValidTree(after);
  });
});

describe("resizeFocused", () => {
  const row = (focus: string, sizes = [0.5, 0.5]): LayoutDoc => docOf(split(Axis.Row, sizes, group("g1", ["a"]), group("g2", ["b"])), focus);
  const three = (focus: string): LayoutDoc => docOf(split(Axis.Row, evenSizes(3), group("g1", ["a"]), group("g2", ["b"]), group("g3", ["c"])), focus);
  const nested = (focus: string): LayoutDoc => docOf(split(Axis.Row, [0.5, 0.5], group("g1", ["a"]), split(Axis.Column, [0.5, 0.5], group("g2", ["b"]), group("g3", ["c"]))), focus);
  const topped = (focus: string): LayoutDoc => docOf(split(Axis.Column, [0.5, 0.5], split(Axis.Row, [0.5, 0.5], group("g1", ["a"]), group("g2", ["b"])), group("g3", ["c"])), focus);

  const grows: [string, LayoutDoc, Direction, number[][]][] = [
    ["right, one step", row("a"), Direction.Right, [[0.55, 0.45]]],
    ["left, one step", row("b"), Direction.Left, [[0.45, 0.55]]],
    ["right from the middle of three", three("b"), Direction.Right, [[1 / 3, 1 / 3 + 0.05, 1 / 3 - 0.05]]],
    ["left from the middle of three", three("b"), Direction.Left, [[1 / 3 - 0.05, 1 / 3 + 0.05, 1 / 3]]],
    ["down inside a column", nested("b"), Direction.Down, [[0.5, 0.5], [0.55, 0.45]]],
    ["up inside a column", nested("c"), Direction.Up, [[0.5, 0.5], [0.45, 0.55]]],
    ["left out of a column uses the row around it", nested("b"), Direction.Left, [[0.45, 0.55], [0.5, 0.5]]],
    ["down from a row uses the column around it", topped("a"), Direction.Down, [[0.55, 0.45], [0.5, 0.5]]],
  ];
  test.each(grows)("grows %s", (_label, start, direction, want) => {
    const after = resizeFocused(start, direction);
    sizesOf(after).forEach((sizes, at) => sizes.forEach((size, i) => expect(size).toBeCloseTo(want[at]![i]!, 9)));
    expect(after.active).toBe(start.active);
    expect(tabsById(after)).toEqual(tabsById(start));
  });

  const refused: [string, LayoutDoc, Direction][] = [
    ["left of the first", row("a"), Direction.Left],
    ["right of the last", row("b"), Direction.Right],
    ["up in a row", row("a"), Direction.Up],
    ["down in a row", row("a"), Direction.Down],
    ["right of a column that is last in its row", nested("b"), Direction.Right],
    ["up from the top of a column", nested("b"), Direction.Up],
    ["a neighbour already at the minimum", row("a", [0.9, 0.1]), Direction.Right],
  ];
  test.each(refused)("no change: %s", (_label, start, direction) => {
    expect(resizeFocused(start, direction)).toBe(start);
  });

  // a negative step shrinks the focused group on that side: the neighbour there grows
  const shrinks: [string, LayoutDoc, Direction, number[]][] = [
    ["right", row("a"), Direction.Right, [0.45, 0.55]],
    ["left", row("b"), Direction.Left, [0.55, 0.45]],
    ["right at the minimum share is refused", row("a", [0.1, 0.9]), Direction.Right, [0.1, 0.9]],
  ];
  test.each(shrinks)("shrinks %s", (_label, start, direction, want) => {
    const after = resizeFocused(start, direction, -RESIZE_STEP);
    expect(after === start ? [...sizesOf(start)[0]!] : sizesOf(after)[0]!.map((size) => Math.round(size * 1e9) / 1e9)).toEqual(want);
  });

  test("a big step stops at the minimum share and the sizes still sum to 1", () => {
    const after = resizeFocused(row("a"), Direction.Right, 0.9);
    const [first, second] = sizesOf(after)[0] as number[];
    expect(second).toBeCloseTo(MIN_SHARE, 9);
    expect((first as number) + (second as number)).toBeCloseTo(1, 9);
    expect(resizeFocused(after, Direction.Right)).toBe(after);
  });

  test("the default step is the constant", () => {
    expect(sizesOf(resizeFocused(row("a"), Direction.Right))[0]?.[0]).toBeCloseTo(0.5 + RESIZE_STEP, 9);
  });

  test("the result is a valid tree", () => {
    const after = resizeFocused(nested("b"), Direction.Left);
    expectValidTree(after);
  });
});
