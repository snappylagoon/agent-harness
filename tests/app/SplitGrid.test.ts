import { describe, expect, test } from "bun:test";

import { Axis, LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { DockOrientation, fromDockview, sameArrangement, toDockview } from "@agent-harness/app/features/layout/DockviewAdapter";
import { defaultLayout, groupsOf, normalize, openSessionPane } from "@agent-harness/app/features/layout/Layout";
import type { DockTree, LayoutDoc } from "@agent-harness/app/features/layout/Layout";
import { GridDirection, gridFor, openGrid, plan, skippedMessage } from "@agent-harness/app/features/layout/SplitGrid";

// The sub-agents' split: the grid rule and its plan are pure; the doc it makes is checked as a tree and through the dock library JSON (happy-dom
// cannot lay out, so the shape and the directions are asserted, not pixels).

const scope = { kind: LayoutScopeKind.Global, id: "" } as const;
const ids = (n: number): string[] => Array.from({ length: n }, (_, at) => `s${at + 1}`);

describe("gridFor", () => {
  test.each([
    [0, 0, 0, []],
    [1, 1, 1, [[0]]],
    [2, 1, 2, [[0, 1]]],
    [3, 1, 3, [[0, 1, 2]]],
    [4, 2, 2, [[0, 1], [2, 3]]],
    [5, 2, 3, [[0, 1, 2], [3, 4]]],
    [6, 2, 3, [[0, 1, 2], [3, 4, 5]]],
    [7, 2, 4, [[0, 1, 2, 3], [4, 5, 6]]],
    [8, 2, 4, [[0, 1, 2, 3], [4, 5, 6, 7]]],
    [9, 2, 4, [[0, 1, 2, 3], [4, 5, 6, 7]]],
  ])("%d chats: %d columns x %d rows", (count, columns, rows, cells) => {
    expect(gridFor(count)).toEqual({ columns, rows, cells });
  });
});

const op = (sessionId: string, referenceSession: string | null, direction: GridDirection) => ({ sessionId, position: { referenceSession, direction } });

describe("plan", () => {
  test("3 chats: a column right of the focused group", () => {
    expect(plan([], ids(3)).ops).toEqual([op("s1", null, "right"), op("s2", "s1", "below"), op("s3", "s2", "below")]);
  });
  test("4 chats: a column, then the second column right of each row", () => {
    expect(plan([], ids(4)).ops).toEqual([op("s1", null, "right"), op("s2", "s1", "below"), op("s3", "s1", "right"), op("s4", "s2", "right")]);
  });
  test.each([1, 2, 3, 4, 5, 6, 7, 8])("%d chats: every chat once, the first is focused, nothing skipped", (n) => {
    const made = plan([], ids(n));
    expect(made.ops.map((one) => one.sessionId).sort()).toEqual(ids(n).sort());
    expect(made).toMatchObject({ focus: "s1", skipped: 0 });
  });
  test("9 chats: the first 8 only, and the rest is counted", () => {
    const made = plan([], ids(9));
    expect(made.ops).toHaveLength(8);
    expect(made.skipped).toBe(1);
    expect(skippedMessage(made.skipped)).toBe("Opened the first 8 of 9");
  });
  test("an open chat is not added again and the grid is computed over the missing ones", () => {
    const made = plan(["s2"], ids(4));
    expect(made.ops).toEqual([op("s1", "s2", "right"), op("s3", "s1", "below"), op("s4", "s3", "below")]);
    expect(made.focus).toBe("s1");
  });
  test("all open: nothing to do but focus", () => {
    expect(plan(ids(3), ids(3))).toEqual({ ops: [], focus: "s1", skipped: 0 });
  });
  test("nothing wanted", () => {
    expect(plan([], [])).toEqual({ ops: [], focus: null, skipped: 0 });
  });
});

// ---- the doc

const lead = (): LayoutDoc => openSessionPane(defaultLayout(scope), "lead", { mode: "open-or-activate" });
const sessions = (n: number) => ids(n).map((sessionId) => ({ sessionId, title: sessionId }));
const sessionOf = (doc: LayoutDoc, tree: DockTree): string[] => groupsOf(tree).flatMap((group) => group.tabs.map((id) => doc.panes[id]?.sessionId ?? "?"));

/** The shape as text: `row(lead,column(s1,s2))`. */
const shape = (doc: LayoutDoc, tree: DockTree = doc.dock): string =>
  tree.type === "group" ? sessionOf(doc, tree).join("+") : `${tree.direction === Axis.Row ? "row" : "column"}(${tree.children.map((child) => shape(doc, child)).join(",")})`;

describe("openGrid", () => {
  test.each([
    [1, "row(lead,s1)", 2],
    [2, "row(lead,column(s1,s2))", 3],
    [3, "row(lead,column(s1,s2,s3))", 4],
    [4, "row(lead,column(row(s1,s3),row(s2,s4)))", 5],
    [5, "row(lead,column(row(s1,s4),row(s2,s5),s3))", 6],
    [6, "row(lead,column(row(s1,s4),row(s2,s5),row(s3,s6)))", 7],
    [8, "row(lead,column(row(s1,s5),row(s2,s6),row(s3,s7),row(s4,s8)))", 9],
  ])("%d sub-agents beside the lead: %s", (n, expected, groups) => {
    const { doc } = openGrid(lead(), sessions(n));
    expect(shape(doc)).toBe(expected);
    expect(groupsOf(doc.dock)).toHaveLength(groups);
    expect(doc.panes[doc.active ?? ""]?.sessionId).toBe("s1");
  });

  test("equal shares in every split", () => {
    const { doc } = openGrid(lead(), sessions(6));
    const sizes = (tree: DockTree): number[][] => (tree.type === "group" ? [] : [[...tree.sizes], ...tree.children.flatMap(sizes)]);
    for (const row of sizes(doc.dock)) {
      for (const size of row) expect(size).toBeCloseTo(1 / row.length, 9);
    }
  });

  test.each([3, 4, 6, 8])("%d: pressing it again changes nothing", (n) => {
    const once = openGrid(lead(), sessions(n)).doc;
    const twice = openGrid(once, sessions(n)).doc;
    expect(twice.dock).toEqual(once.dock);
    expect(twice.panes).toEqual(once.panes);
  });

  test("a chat that is open stays where it is and is focused; the missing ones join it", () => {
    const start = openSessionPane(lead(), "s2", { mode: "beside", title: "s2" });
    const { doc } = openGrid(start, sessions(3));
    expect(shape(doc)).toBe("row(lead,s2,column(s1,s3))");
    expect(Object.values(doc.panes).filter((ref) => ref.sessionId === "s2")).toHaveLength(1);
    expect(doc.panes[doc.active ?? ""]?.sessionId).toBe("s1");
  });

  test("the cap: 10 sub-agents open 8", () => {
    const { doc, plan: made } = openGrid(lead(), sessions(10));
    expect(Object.values(doc.panes).filter((ref) => ref.sessionId !== "lead")).toHaveLength(8);
    expect(made.skipped).toBe(2);
  });

  test("an existing tab arrangement of the person is untouched", () => {
    const start = openSessionPane(openSessionPane(lead(), "x", { mode: "open-or-activate" }), "lead", { mode: "open-or-activate" });
    const { doc } = openGrid(start, sessions(2));
    expect(groupsOf(doc.dock)[0]?.tabs.map((id) => doc.panes[id]?.sessionId)).toEqual(["lead", "x"]);
  });
});

describe("through the dock library JSON", () => {
  test.each([3, 4, 6, 8])("%d sub-agents: the library shows the same groups and orientations", (n) => {
    const { doc } = openGrid(lead(), sessions(n));
    const json = toDockview(doc);
    expect(json.grid.orientation).toBe(DockOrientation.Horizontal);
    expect(sameArrangement(json, doc, true)).toBe(true);
    expect(shape(fromDockview(json, doc))).toBe(shape(normalize(doc)));
  });
});
