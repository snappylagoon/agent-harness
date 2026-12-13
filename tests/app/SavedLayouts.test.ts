import { beforeEach, describe, expect, test } from "bun:test";

import { Axis, LayoutScopeKind, PaneKind, SAVED_LAYOUTS_MAX, SAVED_LAYOUT_NAME_MAX_CHARS, LAYOUT_OWNER, savedLayoutsKey } from "@agent-harness/app/features/layout/Constants";
import { groupsOf, normalize } from "@agent-harness/app/features/layout/Layout";
import type { DockTree, LayoutDoc } from "@agent-harness/app/features/layout/Layout";
import { applyShape, nameProblem, parseSaved, shapeOf, withSaved, withoutSaved } from "@agent-harness/app/features/layout/SavedLayouts";
import type { Shape } from "@agent-harness/app/features/layout/SavedLayouts";
import { applySavedLayout, deleteSavedLayout, getSavedLayouts, resetSavedLayouts, saveLayoutAs } from "@agent-harness/app/features/layout/SavedLayoutsStore";
import { readPluginState, resetPluginState, writePluginState } from "@agent-harness/app/lib/PluginState";

// Named saved layouts (D13.4): the shape of a doc without its panes, applying one, the list rules and the stored value read defensively.

const scope = { kind: LayoutScopeKind.Project, id: "p1" } as const;
const group = (id: string, tabs: string[]): DockTree => ({ type: "group", id, tabs, active: tabs[0] ?? null });
const split = (direction: Axis, sizes: number[], ...children: DockTree[]): DockTree => ({ type: "split", direction, sizes, children });
const docOf = (dock: DockTree, active: string | null = null): LayoutDoc => {
  const ids = groupsOf(dock).flatMap((one) => one.tabs);
  return { v: 1, scope, dock, panes: Object.fromEntries(ids.map((id) => [id, { kind: PaneKind.Chat, sessionId: `s-${id}` }])), active: active ?? ids[0] ?? null };
};
const rowOf = (n: number): LayoutDoc => docOf(n === 1 ? group("g1", ["p1"]) : split(Axis.Row, Array.from({ length: n }, () => 1 / n), ...Array.from({ length: n }, (_, at) => group(`g${at + 1}`, [`p${at + 1}`]))));

const leaf: Shape = { type: "group" };
const twoColumns: Shape = { type: "split", direction: Axis.Row, sizes: [0.7, 0.3], children: [leaf, leaf] };
const mainAndStack: Shape = { type: "split", direction: Axis.Row, sizes: [0.6, 0.4], children: [leaf, { type: "split", direction: Axis.Column, sizes: [0.5, 0.5], children: [leaf, leaf] }] };

const describeTree = (tree: DockTree): string => (tree.type === "group" ? tree.tabs.join("+") : `${tree.direction === Axis.Row ? "r" : "c"}(${tree.children.map(describeTree).join(",")})`);

describe("shapeOf", () => {
  test("keeps the splits, the directions and the sizes, and no pane", () => {
    const doc = docOf(split(Axis.Row, [0.6, 0.4], group("g1", ["a", "b"]), split(Axis.Column, [0.3, 0.7], group("g2", ["c"]), group("g3", ["d"]))));
    expect(shapeOf(doc)).toEqual({ type: "split", direction: Axis.Row, sizes: [0.6, 0.4], children: [leaf, { type: "split", direction: Axis.Column, sizes: [0.3, 0.7], children: [leaf, leaf] }] });
    expect(JSON.stringify(shapeOf(doc))).not.toContain("tabs");
  });
});

describe("applyShape", () => {
  const cases: [string, LayoutDoc, Shape, string][] = [
    ["as many groups as leaves: the groups fill the leaves in reading order", rowOf(2), twoColumns, "r(p1,p2)"],
    ["more groups than leaves: the extra panes are tabs of the last group", rowOf(4), twoColumns, "r(p1,p2+p3+p4)"],
    ["fewer groups than leaves: the missing groups are not created", rowOf(2), mainAndStack, "r(p1,p2)"],
    ["three groups into a main and a stack", rowOf(3), mainAndStack, "r(p1,c(p2,p3))"],
    ["one group stays one group", rowOf(1), mainAndStack, "p1"],
  ];
  test.each(cases)("%s", (_name, doc, shape, want) => {
    const after = applyShape(doc, shape);
    expect(describeTree(after.dock)).toBe(want);
    expect(Object.keys(after.panes).sort()).toEqual(Object.keys(doc.panes).sort());
    expect(after.active).toBe(doc.active);
  });

  test("the sizes of the shape are used, and the sizes of a pruned split are scaled to 1", () => {
    const sizes = (doc: LayoutDoc): number[] => (doc.dock.type === "split" ? [...doc.dock.sizes] : []);
    expect(sizes(applyShape(rowOf(2), twoColumns))).toEqual([0.7, 0.3]);
    const three: Shape = { type: "split", direction: Axis.Row, sizes: [0.5, 0.3, 0.2], children: [leaf, leaf, leaf] };
    expect(sizes(applyShape(rowOf(2), three)).map((size) => Math.round(size * 1000) / 1000)).toEqual([0.625, 0.375]);
  });

  test("a focused pane that moved into the last group's tabs becomes its visible tab", () => {
    const after = applyShape({ ...rowOf(4), active: "p4" }, twoColumns);
    expect(groupsOf(after.dock)[1]?.active).toBe("p4");
  });

  test("the same doc comes back when it already has the shape", () => {
    const doc = rowOf(2);
    expect(applyShape(doc, { type: "split", direction: Axis.Row, sizes: [0.5, 0.5], children: [leaf, leaf] })).toBe(doc);
  });

  test("the round trip: save the shape of a doc, apply it to a doc of the same group count", () => {
    const source = docOf(split(Axis.Column, [0.4, 0.6], group("g1", ["a"]), split(Axis.Row, [0.5, 0.5], group("g2", ["b"]), group("g3", ["c"]))));
    const target = applyShape(rowOf(3), shapeOf(source));
    expect(describeTree(target.dock)).toBe("c(p1,r(p2,p3))");
    expect(shapeOf(target)).toEqual(shapeOf(normalize(source)));
  });
});

describe("names", () => {
  test.each([
    ["Review", null],
    ["  Review  ", null],
    ["a".repeat(SAVED_LAYOUT_NAME_MAX_CHARS), null],
    ["", "Give the layout a name"],
    ["   ", "Give the layout a name"],
    ["a".repeat(SAVED_LAYOUT_NAME_MAX_CHARS + 1), `A name has at most ${SAVED_LAYOUT_NAME_MAX_CHARS} characters`],
    ["bad\nname", "A name cannot hold control characters"],
  ])("nameProblem(%p) is %p", (name, problem) => {
    expect(nameProblem(name)).toBe(problem);
  });
});

describe("the list", () => {
  const full = Array.from({ length: SAVED_LAYOUTS_MAX }, (_, at) => ({ name: `L${at}`, shape: twoColumns }));

  test("a new name is appended, trimmed", () => {
    const result = withSaved([], "  Review ", twoColumns);
    expect(result.ok && result.list.map((one) => one.name)).toEqual(["Review"]);
  });

  test("a name already there, in any case, is replaced in its place", () => {
    const result = withSaved([{ name: "Review", shape: twoColumns }, { name: "Focus", shape: leaf }], "review", mainAndStack);
    expect(result.ok && result.list).toEqual([{ name: "review", shape: mainAndStack }, { name: "Focus", shape: leaf }]);
  });

  test("past the limit a new name is refused with the reason, and a replacement is still allowed", () => {
    expect(withSaved(full, "Extra", leaf)).toEqual({ ok: false, reason: `At most ${SAVED_LAYOUTS_MAX} layouts can be saved: delete one first` });
    expect(withSaved(full, "l3", leaf).ok).toBe(true);
  });

  test("an invalid name is refused", () => {
    expect(withSaved([], " ", leaf)).toEqual({ ok: false, reason: "Give the layout a name" });
  });

  test("delete removes by name in any case", () => {
    expect(withoutSaved([{ name: "Review", shape: leaf }], "REVIEW")).toEqual([]);
  });
});

describe("a stored value", () => {
  const good = { name: "Review", shape: twoColumns };
  test.each([
    ["nothing", null, []],
    ["a string", "junk", []],
    ["no list", { v: 1 }, []],
    ["a list that is not a list", { layouts: "x" }, []],
    ["a good entry", { layouts: [good] }, [good]],
    ["an entry with no name", { layouts: [{ shape: twoColumns }, good] }, [good]],
    ["an entry with a bad name", { layouts: [{ name: "", shape: twoColumns }, good] }, [good]],
    ["an entry with a bad shape", { layouts: [{ name: "x", shape: { type: "split", direction: "diagonal", sizes: [1, 1], children: [leaf, leaf] } }, good] }, [good]],
    ["a split with one child", { layouts: [{ name: "x", shape: { type: "split", direction: Axis.Row, sizes: [1], children: [leaf] } }, good] }, [good]],
    ["sizes that do not match the children", { layouts: [{ name: "x", shape: { type: "split", direction: Axis.Row, sizes: [1, 1, 1], children: [leaf, leaf] } }, good] }, [good]],
    ["a size that is not positive", { layouts: [{ name: "x", shape: { type: "split", direction: Axis.Row, sizes: [1, -1], children: [leaf, leaf] } }, good] }, [good]],
    ["a repeated name", { layouts: [good, { name: "REVIEW", shape: leaf }] }, [good]],
  ])("%s", (_name, raw, want) => {
    expect(parseSaved(raw)).toEqual(want);
  });

  test("more than the limit keeps the first ones", () => {
    const many = Array.from({ length: SAVED_LAYOUTS_MAX + 5 }, (_, at) => ({ name: `L${at}`, shape: leaf }));
    expect(parseSaved({ layouts: many }).map((one) => one.name)).toEqual(many.slice(0, SAVED_LAYOUTS_MAX).map((one) => one.name));
  });

  test("a shape nested too deep is refused", () => {
    let deep: unknown = leaf;
    for (let at = 0; at < 12; at += 1) {
      deep = { type: "split", direction: at % 2 === 0 ? Axis.Row : Axis.Column, sizes: [1, 1], children: [deep, leaf] };
    }
    expect(parseSaved({ layouts: [{ name: "deep", shape: deep }] })).toEqual([]);
  });
});

describe("the store", () => {
  beforeEach(() => {
    resetPluginState();
    resetSavedLayouts();
  });

  test("save, apply, delete, and the list survives a reload (memory dropped, storage kept)", () => {
    expect(saveLayoutAs(scope, "Review", docOf(split(Axis.Row, [0.7, 0.3], group("g1", ["a"]), group("g2", ["b"]))))).toMatchObject({ ok: true });
    resetSavedLayouts();
    expect(getSavedLayouts(scope).map((one) => one.name)).toEqual(["Review"]);
    expect(describeTree(applySavedLayout(scope, "review", rowOf(3)).dock)).toBe("r(p1,p2+p3)");
    deleteSavedLayout(scope, "Review");
    resetSavedLayouts();
    expect(getSavedLayouts(scope)).toEqual([]);
  });

  test("an unknown name applies nothing", () => {
    const doc = rowOf(2);
    expect(applySavedLayout(scope, "nope", doc)).toBe(doc);
  });

  test("the project and the global lists are apart", () => {
    saveLayoutAs(scope, "Mine", rowOf(2));
    expect(getSavedLayouts({ kind: LayoutScopeKind.Global, id: "" })).toEqual([]);
    expect(savedLayoutsKey(LayoutScopeKind.Global, "")).toBe("dock.saved.global");
  });

  test("a corrupt stored value gives the empty list", () => {
    writePluginState(LAYOUT_OWNER, savedLayoutsKey(scope.kind, scope.id), { layouts: [{ name: 3 }] });
    expect(getSavedLayouts(scope)).toEqual([]);
    expect(readPluginState(LAYOUT_OWNER, "dock.saved.nothing")).toBeNull();
  });
});
