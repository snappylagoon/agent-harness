import { describe, expect, test } from "bun:test";

import { Axis, LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { DOCKVIEW_OPTIONS, fromDockview, sameArrangement, sizesKey, toDockview } from "@agent-harness/app/features/layout/DockviewAdapter";
import { defaultLayout, ensureTasksPane, normalize, tasksPaneId } from "@agent-harness/app/features/layout/Layout";
import type { DockTree, LayoutDoc } from "@agent-harness/app/features/layout/Layout";

// The adapter between the neutral dock tree and the dock library JSON: a round trip keeps the doc, invalid JSON gives the default layout.

const scope = { kind: LayoutScopeKind.Project, id: "p1" } as const;
const group = (id: string, tabs: string[], active: string | null = tabs[0] ?? null): DockTree => ({ type: "group", id, tabs, active });
const split = (direction: Axis, sizes: number[], ...children: DockTree[]): DockTree => ({ type: "split", direction, sizes, children });
const doc = (dock: DockTree, ids: string[], active: string | null = null): LayoutDoc =>
  normalize({ v: 1, scope, dock, panes: Object.fromEntries(ids.map((id) => [id, { kind: PaneKind.Chat, sessionId: `s-${id}` }])), active });

const layouts: Record<string, LayoutDoc> = {
  "a single group": doc(group("g1", ["a", "b"]), ["a", "b"]),
  "a two-way split": doc(split(Axis.Row, [0.5, 0.5], group("g1", ["a"]), group("g2", ["b"])), ["a", "b"], "b"),
  "a nested split": doc(split(Axis.Row, [0.5, 0.5], group("g1", ["a"]), split(Axis.Column, [0.5, 0.5], group("g2", ["b"]), group("g3", ["c"]))), ["a", "b", "c"], "c"),
  "uneven sizes": doc(split(Axis.Column, [0.25, 0.75], group("g1", ["a"]), group("g2", ["b"])), ["a", "b"]),
  "an active tab that is not the first": doc(group("g1", ["a", "b", "c"], "c"), ["a", "b", "c"], "c"),
  "a plugin pane": normalize({ ...doc(group("g1", ["a", "p"]), ["a"]), panes: { a: { kind: PaneKind.Chat, sessionId: "s-a" }, p: { kind: PaneKind.Plugin, pluginEntry: "ui-plugins/hello.notes", title: "Notes" } } }),
  "8 panes": doc(
    split(Axis.Row, [0.25, 0.25, 0.25, 0.25], group("g1", ["a", "b"]), group("g2", ["c", "d"]), group("g3", ["e", "f"]), group("g4", ["g", "h"])),
    ["a", "b", "c", "d", "e", "f", "g", "h"],
    "e",
  ),
};

describe("toDockview and fromDockview", () => {
  test.each(Object.entries(layouts))("a round trip keeps %s", (_name, one) => {
    expect(fromDockview(toDockview(one), one)).toEqual(one);
  });

  test("the panel params hold the pane id and kind only", () => {
    const json = toDockview(layouts["a single group"] as LayoutDoc);
    expect(json.panels.a?.params).toEqual({ paneId: "a", kind: PaneKind.Chat });
  });

  test("every panel stays mounted and nothing floats", () => {
    expect(DOCKVIEW_OPTIONS).toEqual({ defaultRenderer: "always", disableFloatingGroups: true });
  });
});

describe("fromDockview with invalid input", () => {
  const base = layouts["a two-way split"] as LayoutDoc;
  const valid = () => JSON.parse(JSON.stringify(toDockview(base)));
  const mutate = (change: (json: ReturnType<typeof valid>) => void) => {
    const json = valid();
    change(json);
    return json;
  };
  const cyclic = () => {
    const json = valid();
    json.grid.root.data.push(json.grid.root);
    return json;
  };
  let garbage: unknown = { type: "leaf", data: null };
  for (let i = 0; i < 40; i += 1) {
    garbage = { type: "branch", data: [garbage], size: 1 };
  }

  const cases: Record<string, unknown> = {
    null: null,
    undefined: undefined,
    "a string": "x",
    "a number": 7,
    "an empty object": {},
    "a grid without a root": mutate((json) => delete json.grid.root),
    "a branch with no children": mutate((json) => (json.grid.root.data = [])),
    "an unknown panel id in a group": mutate((json) => (json.grid.root.data[0].data.views = ["zzz"])),
    "a NaN size": mutate((json) => (json.grid.root.data[0].size = Number.NaN)),
    "a negative size": mutate((json) => (json.grid.root.data[1].size = -5)),
    "a panel without an id": mutate((json) => delete json.panels.a.id),
    "a cyclic branch": cyclic(),
    "deeply nested garbage": { grid: { root: garbage, width: 1, height: 1, orientation: "HORIZONTAL" }, panels: {} },
  };

  test.each(Object.entries(cases))("%s gives the default layout", (_name, json) => {
    expect(fromDockview(json, base)).toEqual(defaultLayout(scope));
  });
});

describe("fromDockview after the library closed a chat tab", () => {
  const chatsOf = (...ids: string[]): LayoutDoc => {
    const base = doc(group("g1", ids), ids);
    return { ...base, panes: Object.fromEntries(ids.map((id) => [id, { kind: PaneKind.Chat, sessionId: id.split(":")[1] ?? id }])) };
  };
  /** The doc after the library dropped `paneId` from its single group. */
  const closed = (one: LayoutDoc, paneId: string): LayoutDoc => {
    const json = JSON.parse(JSON.stringify(toDockview(one)));
    delete json.panels[paneId];
    json.grid.root.data[0].data.views = json.grid.root.data[0].data.views.filter((id: string) => id !== paneId);
    return fromDockview(json, one);
  };
  const ids = (one: LayoutDoc): string[] => Object.keys(one.panes).sort();

  test.each([
    ["the Tasks tab of the closed chat closes with it", ["chat:a", "chat:b"], "chat:a", ["chat:b"]],
    ["the last pane closed leaves an empty dock", ["chat:a"], "chat:a", []],
    ["a Tasks tab stays while another pane shows the same chat", ["chat:a", "chat:a:2"], "chat:a", ["chat:a:2", tasksPaneId("a")]],
  ])("%s", (_name, open, close, left) => {
    expect(ids(closed(ensureTasksPane(chatsOf(...open), "a"), close))).toEqual([...left].sort());
  });
});

// Does the library already show the doc? Presets rebuild the tree of the same groups, so the tabs alone cannot tell.
describe("sameArrangement", () => {
  const row = layouts["a two-way split"] as LayoutDoc;
  const column = doc(split(Axis.Column, [0.5, 0.5], group("g1", ["a"]), group("g2", ["b"])), ["a", "b"], "b");
  const swapped = doc(split(Axis.Row, [0.5, 0.5], group("g2", ["b"]), group("g1", ["a"])), ["a", "b"], "b");
  const wide = doc(split(Axis.Row, [0.8, 0.2], group("g1", ["a"]), group("g2", ["b"])), ["a", "b"], "b");
  const near = doc(split(Axis.Row, [0.51, 0.49], group("g1", ["a"]), group("g2", ["b"])), ["a", "b"], "b");

  test.each([
    ["the same doc", row, true, true],
    ["another group id: not compared", doc(split(Axis.Row, [0.5, 0.5], group("x", ["a"]), group("y", ["b"])), ["a", "b"], "b"), true, true],
    ["the other direction", column, false, false],
    ["the groups in another order", swapped, false, false],
    ["other sizes: seen only when asked", wide, true, false],
    ["sizes within the tolerance", near, true, true],
    ["a nested tree against a flat one", layouts["a nested split"] as LayoutDoc, false, false],
  ])("%s", (_name, other, sizesIgnored, sizesCompared) => {
    expect(sameArrangement(toDockview(row), other, false)).toBe(sizesIgnored);
    expect(sameArrangement(toDockview(row), other, true)).toBe(sizesCompared);
  });

  test("a single group is the grid's one-child branch", () => {
    expect(sameArrangement(toDockview(layouts["a single group"] as LayoutDoc), layouts["a single group"] as LayoutDoc, true)).toBe(true);
  });

  test("a grid with no measured size has no shares to compare", () => {
    const json = JSON.parse(JSON.stringify(toDockview(row)));
    json.grid.root.data.forEach((one: { size: number }) => (one.size = Number.NaN));
    expect(sameArrangement(json, wide, true)).toBe(true);
  });

  test.each([["junk"], [null], [{ grid: {} }], [{ grid: { orientation: "SIDEWAYS", root: {} } }]])("%p is not the same", (json) => {
    expect(sameArrangement(json, row, false)).toBe(false);
  });

  test("sizesKey tells a size change, not a group change", () => {
    expect(sizesKey(row.dock)).not.toBe(sizesKey(wide.dock));
    expect(sizesKey(row.dock)).toBe(sizesKey(swapped.dock));
  });
});
