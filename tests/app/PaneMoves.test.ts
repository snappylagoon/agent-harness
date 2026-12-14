import { describe, expect, test } from "bun:test";

import { Axis, Direction, LayoutScopeKind, MAX_CHAT_PANES, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { fromDockview, toDockview } from "@agent-harness/app/features/layout/DockviewAdapter";
import { groupsOf, normalize } from "@agent-harness/app/features/layout/Layout";
import type { DockTree, LayoutDoc } from "@agent-harness/app/features/layout/Layout";
import { flipSplit, joinPane, movePaneToNewGroup, rotateGroups, swapPanes } from "@agent-harness/app/features/layout/PaneMoves";

// Pane moves (pure): swap, rotate, break out, join, flip. All panes kept, same doc object when nothing changes, sizes sum to 1, focus kept.

// Global scope: no project Tasks tab is reconciled into the fixtures (the dockview round trip would add it).
const scope = { kind: LayoutScopeKind.Global, id: "" } as const;
const group = (id: string, tabs: string[], active: string | null = tabs[0] ?? null): DockTree => ({ type: "group", id, tabs, active });
const split = (direction: Axis, sizes: number[], ...children: DockTree[]): DockTree => ({ type: "split", direction, sizes, children });
const row = (sizes: number[], ...children: DockTree[]): DockTree => split(Axis.Row, sizes, ...children);
const col = (sizes: number[], ...children: DockTree[]): DockTree => split(Axis.Column, sizes, ...children);
const doc = (dock: DockTree, active: string | null): LayoutDoc => {
  const ids = groupsOf(dock).flatMap((one) => one.tabs);
  return normalize({ v: 1, scope, dock, panes: Object.fromEntries(ids.map((id) => [id, { kind: PaneKind.Chat, sessionId: `s-${id}` }])), active });
};
const tabs = (layout: LayoutDoc): string[][] => groupsOf(layout.dock).map((one) => [...one.tabs]);
const allPanes = (layout: LayoutDoc): string[] => groupsOf(layout.dock).flatMap((one) => one.tabs).sort();

const sizesOk = (tree: DockTree): boolean =>
  tree.type === "group" || (Math.abs(tree.sizes.reduce((sum, size) => sum + size, 0) - 1) < 1e-9 && tree.sizes.length === tree.children.length && tree.children.every(sizesOk));
const alternates = (tree: DockTree): boolean => tree.type === "group" || tree.children.every((child) => (child.type === "group" || child.direction !== tree.direction) && alternates(child));

// Whatever a move does: same panes, valid sizes, alternating axes, an active pane that exists, a round trip through the dock adapter.
// `roundTrip` is off for legacy session Tasks tabs: the project Tasks policy drops them when a layout is read back.
function expectSound(before: LayoutDoc, after: LayoutDoc, roundTrip = true): void {
  expect(allPanes(after)).toEqual(allPanes(before));
  expect(after.panes).toEqual(before.panes);
  expect(after.active).toBe(before.active);
  expect(sizesOk(after.dock)).toBe(true);
  expect(alternates(after.dock)).toBe(true);
  expect(normalize(after)).toEqual(after);
  if (roundTrip) expect(fromDockview(toDockview(after), after)).toEqual(after);
}

const three = doc(row([0.5, 0.25, 0.25], group("g1", ["a"]), group("g2", ["b"]), group("g3", ["c"])), "a");
const nested = doc(row([0.5, 0.5], group("g1", ["a"]), col([0.3, 0.7], group("g2", ["b"]), group("g3", ["c"]))), "b");
const grid = doc(col([0.5, 0.5], row([0.5, 0.5], group("g1", ["a"]), group("g2", ["b"])), row([0.5, 0.5], group("g3", ["c"]), group("g4", ["d"]))), "a");
const five = doc(row([0.2, 0.2, 0.2, 0.2, 0.2], ...["a", "b", "c", "d", "e"].map((id, at) => group(`g${at + 1}`, [id]))), "c");
const multi = doc(row([0.5, 0.5], group("g1", ["a", "b", "c"], "b"), group("g2", ["d", "e"])), "b");
const single = doc(group("g1", ["a"]), "a");

describe("swapPanes", () => {
  test.each([
    ["three groups, right", three, Direction.Right, [["b"], ["a"], ["c"]]],
    ["three groups, from the middle, left", { ...three, active: "b" }, Direction.Left, [["b"], ["a"], ["c"]]],
    ["nested, left", nested, Direction.Left, [["b"], ["a"], ["c"]]],
    ["nested, down", nested, Direction.Down, [["a"], ["c"], ["b"]]],
    ["grid, down from the top left", grid, Direction.Down, [["c"], ["b"], ["a"], ["d"]]],
    ["groups with several tabs", multi, Direction.Right, [["d", "e"], ["a", "b", "c"]]],
  ] as const)("%s", (_name, start, direction, expected) => {
    const after = swapPanes(start, direction);
    expect(tabs(after)).toEqual(expected as unknown as string[][]);
    expectSound(start, after);
  });

  test("the slots keep their sizes", () => {
    const after = swapPanes(three, Direction.Right);
    expect(after.dock).toMatchObject({ sizes: [0.5, 0.25, 0.25] });
  });

  test.each([
    ["one group", single, Direction.Right],
    ["no neighbour at the left edge", three, Direction.Left],
    ["no neighbour above", three, Direction.Up],
    ["a corner with no neighbour", grid, Direction.Up],
    ["no focused pane", { ...three, active: null }, Direction.Right],
  ] as const)("no change: %s", (_name, start, direction) => {
    expect(swapPanes(start, direction)).toBe(start);
  });

  test("swapping back restores the doc", () => {
    const moved = swapPanes(three, Direction.Right);
    expect(swapPanes(moved, Direction.Left)).toEqual(three);
  });
});

describe("rotateGroups", () => {
  test.each([
    ["two groups", doc(row([0.5, 0.5], group("g1", ["a"]), group("g2", ["b"])), "a"), 1, [["b"], ["a"]]],
    ["three groups forward", three, 1, [["c"], ["a"], ["b"]]],
    ["three groups back", three, -1, [["b"], ["c"], ["a"]]],
    ["five groups by 2", five, 2, [["d"], ["e"], ["a"], ["b"], ["c"]]],
    ["a step past the count wraps", three, 4, [["c"], ["a"], ["b"]]],
    ["nested splits", nested, 1, [["c"], ["a"], ["b"]]],
    ["groups with several tabs", multi, 1, [["d", "e"], ["a", "b", "c"]]],
  ] as const)("%s", (_name, start, step, expected) => {
    const after = rotateGroups(start, step);
    expect(tabs(after)).toEqual(expected as unknown as string[][]);
    expectSound(start, after);
  });

  test("the tree shape and sizes stay", () => {
    const after = rotateGroups(nested, 1);
    expect(after.dock).toMatchObject({ type: "split", direction: Axis.Row, sizes: [0.5, 0.5] });
  });

  test.each([
    ["one group", single, 1],
    ["step 0", three, 0],
    ["a full turn", three, 3],
    ["a step that is not a number", three, Number.NaN],
  ] as const)("no change: %s", (_name, start, step) => {
    expect(rotateGroups(start, step)).toBe(start);
  });

  test.each([three, nested, five, grid])("forward then back is the same doc", (start) => {
    expect(rotateGroups(rotateGroups(start, 1), -1)).toEqual(start);
    expect(rotateGroups(rotateGroups(start, 2), -2)).toEqual(start);
  });
});

describe("movePaneToNewGroup", () => {
  test.each([
    ["right", Direction.Right, [["a", "c"], ["b"], ["d", "e"]]],
    ["left", Direction.Left, [["b"], ["a", "c"], ["d", "e"]]],
    ["down: wraps the group in a column", Direction.Down, [["a", "c"], ["b"], ["d", "e"]]],
    ["up", Direction.Up, [["b"], ["a", "c"], ["d", "e"]]],
  ] as const)("a tab of a group of three, %s", (_name, direction, expected) => {
    const after = movePaneToNewGroup(multi, "b", direction);
    expect(tabs(after)).toEqual(expected as unknown as string[][]);
    expectSound(multi, after);
  });

  test("on the split's own axis the group's share is halved", () => {
    const after = movePaneToNewGroup(multi, "b", Direction.Right);
    expect(after.dock).toMatchObject({ direction: Axis.Row, sizes: [0.25, 0.25, 0.5] });
  });

  test("on the other axis the group is wrapped in a split", () => {
    const after = movePaneToNewGroup(multi, "b", Direction.Down);
    expect(after.dock).toMatchObject({ direction: Axis.Row, sizes: [0.5, 0.5], children: [{ type: "split", direction: Axis.Column, sizes: [0.5, 0.5] }, { type: "group" }] });
  });

  test("the group the tab leaves shows a neighbour tab, the new group shows the tab", () => {
    const after = movePaneToNewGroup(multi, "b", Direction.Right);
    expect(groupsOf(after.dock).map((one) => one.active)).toEqual(["a", "b", "d"]);
  });

  test("a new group id is unused", () => {
    const ids = groupsOf(movePaneToNewGroup(multi, "d", Direction.Left).dock).map((one) => one.id);
    expect(new Set(ids).size).toBe(3);
  });

  test("the chat cap is untouched", () => {
    const ids = Array.from({ length: MAX_CHAT_PANES }, (_x, at) => `c${at}`);
    const full = doc(group("g1", ids), "c0");
    const after = movePaneToNewGroup(full, "c3", Direction.Right);
    expect(allPanes(after)).toHaveLength(MAX_CHAT_PANES);
    expectSound(full, after);
  });

  test.each([
    ["a group with one tab", three, "a"],
    ["an unknown pane", multi, "zzz"],
    ["one pane alone", single, "a"],
  ] as const)("no change: %s", (_name, start, id) => {
    expect(movePaneToNewGroup(start, id, Direction.Right)).toBe(start);
  });

  test.each([Direction.Right, Direction.Left, Direction.Up, Direction.Down])("break %s then join back restores the group count", (direction) => {
    const broken = movePaneToNewGroup(multi, "b", direction);
    expect(groupsOf(broken.dock)).toHaveLength(3);
    const opposite = { [Direction.Right]: Direction.Left, [Direction.Left]: Direction.Right, [Direction.Up]: Direction.Down, [Direction.Down]: Direction.Up }[direction];
    const joined = joinPane(broken, "b", opposite);
    expect(groupsOf(joined.dock)).toHaveLength(2);
    expect(allPanes(joined)).toEqual(allPanes(multi));
  });
});

describe("joinPane", () => {
  test.each([
    ["into the right group, the emptied group goes", three, "a", Direction.Right, [["b", "a"], ["c"]]],
    ["from the middle to the left", three, "b", Direction.Left, [["a", "b"], ["c"]]],
    ["a tab of a group with several", multi, "b", Direction.Right, [["a", "c"], ["d", "e", "b"]]],
    ["nested, down", nested, "b", Direction.Down, [["a"], ["c", "b"]]],
    ["grid, right", grid, "a", Direction.Right, [["b", "a"], ["c"], ["d"]]],
  ] as const)("%s", (_name, start, id, direction, expected) => {
    const after = joinPane(start, id, direction);
    expect(tabs(after)).toEqual(expected as unknown as string[][]);
    expectSound(start, after);
  });

  test("a one-child split collapses", () => {
    const after = joinPane(nested, "b", Direction.Down);
    expect(after.dock).toMatchObject({ type: "split", direction: Axis.Row });
    expect(groupsOf(after.dock)).toHaveLength(2);
    const tall = doc(col([0.5, 0.5], group("g1", ["a"]), group("g2", ["b"])), "a");
    expect(joinPane(tall, "a", Direction.Down).dock).toMatchObject({ type: "group", tabs: ["b", "a"] });
  });

  test("the joined pane is shown when it was the focused one, else the target keeps its tab", () => {
    expect(groupsOf(joinPane(multi, "b", Direction.Right).dock)[1]?.active).toBe("b");
    expect(groupsOf(joinPane(multi, "a", Direction.Right).dock)[1]?.active).toBe("d");
  });

  test.each([
    ["no neighbour", three, "a", Direction.Left],
    ["one group", single, "a", Direction.Right],
    ["an unknown pane", three, "zzz", Direction.Right],
  ] as const)("no change: %s", (_name, start, id, direction) => {
    expect(joinPane(start, id, direction)).toBe(start);
  });
});

describe("flipSplit", () => {
  test.each([
    ["a row becomes a column", doc(row([0.3, 0.7], group("g1", ["a"]), group("g2", ["b"])), "a"), Axis.Column, [0.3, 0.7]],
    ["a column becomes a row", doc(col([0.4, 0.6], group("g1", ["a"]), group("g2", ["b"])), "b"), Axis.Row, [0.4, 0.6]],
  ] as const)("%s", (_name, start, direction, sizes) => {
    const after = flipSplit(start);
    expect(after.dock).toMatchObject({ direction, sizes });
    expectSound(start, after);
  });

  test("only the split of the focused group flips", () => {
    const deep = doc(row([0.5, 0.5], group("g1", ["a"]), col([0.5, 0.5], group("g2", ["b"]), row([0.4, 0.6], group("g3", ["c"]), group("g4", ["d"])))), "c");
    const after = flipSplit(deep);
    expect(after.dock).toMatchObject({ direction: Axis.Row, sizes: [0.5, 0.5], children: [{ type: "group" }, { type: "split", direction: Axis.Column, sizes: [0.5, 0.2, 0.3] }] });
    expectSound(deep, after);
  });

  test("a flip into the axis of the parent merges them (sizes multiply)", () => {
    const after = flipSplit(nested);
    expect(alternates(after.dock)).toBe(true);
    expect(after.dock).toMatchObject({ direction: Axis.Row, sizes: [0.5, 0.15, 0.35] });
    expect(tabs(after)).toEqual(tabs(nested));
  });

  test("flipping twice restores a plain split", () => {
    const start = doc(row([0.3, 0.7], group("g1", ["a"]), group("g2", ["b"])), "a");
    expect(flipSplit(flipSplit(start))).toEqual(start);
  });

  test("a group with several tabs flips with its split", () => {
    const after = flipSplit(multi);
    expect(after.dock).toMatchObject({ direction: Axis.Column });
    expectSound(multi, after);
  });

  test.each([
    ["one group", single],
    ["no focused pane in a split", { ...three, active: null }],
  ] as const)("no change: %s", (_name, start) => {
    if (start.active === null && groupsOf(start.dock).length > 1) {
      expect(flipSplit(start).active).toBe(start.active);
    } else {
      expect(flipSplit(start)).toBe(start);
    }
  });
});

describe("a chat with its Tasks tab", () => {
  // the chat "a" has its Tasks tab ("ta", before it) in its group, as the app makes it for every chat of the orchestrator agent
  const withTasks = (): LayoutDoc => {
    const base = doc(row([0.5, 0.5], group("g1", ["ta", "a"], "a"), group("g2", ["tb", "b"], "b")), "a");
    return { ...base, panes: { ...base.panes, ta: { kind: PaneKind.Tasks, title: "Tasks", sessionId: "s-a" }, tb: { kind: PaneKind.Tasks, title: "Tasks", sessionId: "s-b" } } };
  };

  test("join takes the Tasks tab along: no group is left with a Tasks tab alone", () => {
    const start = withTasks();
    const after = joinPane(start, "a", Direction.Right);
    expect(tabs(after)).toEqual([["tb", "b", "ta", "a"]]);
    expectSound(start, after, false);
  });

  test("break out takes the Tasks tab along, and a chat that is its group's only tabs stays", () => {
    const joined = joinPane(withTasks(), "a", Direction.Right);
    const after = movePaneToNewGroup(joined, "a", Direction.Right);
    expect(tabs(after)).toEqual([["tb", "b"], ["ta", "a"]]);
    expectSound(joined, after, false);
    expect(movePaneToNewGroup(withTasks(), "a", Direction.Right)).toEqual(withTasks());
  });
});
