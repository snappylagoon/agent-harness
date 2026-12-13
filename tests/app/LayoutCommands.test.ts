import { describe, expect, test } from "bun:test";

import { Axis, LayoutCommand, LayoutPreset, LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { groupsOf } from "@agent-harness/app/features/layout/Layout";
import type { DockTree, LayoutDoc } from "@agent-harness/app/features/layout/Layout";
import { LAYOUT_COMMANDS, ONE_GROUP_REASON, SINGLE_TAB_REASON, currentPreset, layoutLabel, layoutResult, layoutUnavailable } from "@agent-harness/app/features/layout/LayoutCommands";
import { applyPreset } from "@agent-harness/app/features/layout/Presets";

// The table of layout commands (D13): every id once, the labels the palette shows, and each command's result on four panes.

const scope = { kind: LayoutScopeKind.Global, id: "" } as const;
const group = (id: string, tabs: string[]): DockTree => ({ type: "group", id, tabs, active: tabs[0] ?? null });
const docOf = (dock: DockTree, active: string): LayoutDoc => ({
  v: 1,
  scope,
  dock,
  panes: Object.fromEntries(groupsOf(dock).flatMap((one) => one.tabs).map((id) => [id, { kind: PaneKind.Chat, sessionId: `s-${id}` }])),
  active,
});
const four = (active = "p1"): LayoutDoc => docOf({ type: "split", direction: Axis.Row, sizes: [0.25, 0.25, 0.25, 0.25], children: [1, 2, 3, 4].map((n) => group(`g${n}`, [`p${n}`])) }, active);
const describeTree = (tree: DockTree): string => (tree.type === "group" ? tree.tabs.join("+") : `${tree.direction === Axis.Row ? "r" : "c"}(${tree.children.map(describeTree).join(",")})`);
const alone = docOf(group("g1", ["p1"]), "p1");

describe("the table", () => {
  test("every layout command is in it once", () => {
    expect(LAYOUT_COMMANDS.map((one) => one.id).sort()).toEqual(Object.values(LayoutCommand).sort());
    expect(new Set(LAYOUT_COMMANDS.map((one) => one.label)).size).toBe(LAYOUT_COMMANDS.length);
  });

  test.each([
    [LayoutCommand.PresetEvenHorizontal, "Layout: even horizontal"],
    [LayoutCommand.PresetEvenVertical, "Layout: even vertical"],
    [LayoutCommand.PresetMainVertical, "Layout: main vertical"],
    [LayoutCommand.PresetMainHorizontal, "Layout: main horizontal"],
    [LayoutCommand.PresetTiled, "Layout: tiled"],
    [LayoutCommand.NextPreset, "Layout: next preset"],
    [LayoutCommand.Equalize, "Layout: equalise panes"],
    [LayoutCommand.SwapLeft, "Pane: swap left"],
    [LayoutCommand.SwapDown, "Pane: swap down"],
    [LayoutCommand.Rotate, "Pane: rotate"],
    [LayoutCommand.BreakOut, "Pane: break out to its own split"],
    [LayoutCommand.JoinLeft, "Pane: join the pane on its left"],
    [LayoutCommand.JoinRight, "Pane: join the pane on its right"],
    [LayoutCommand.JoinUp, "Pane: join the pane above it"],
    [LayoutCommand.FlipSplit, "Pane: flip split"],
    [LayoutCommand.GrowRight, "Pane: grow right"],
    [LayoutCommand.ShrinkUp, "Pane: shrink up"],
  ])("the label of %s is %s", (id, label) => {
    expect(layoutLabel(id)).toBe(label);
  });
});

describe("on four panes in a row", () => {
  test.each([
    [LayoutCommand.PresetEvenHorizontal, "r(p1,p2,p3,p4)"],
    [LayoutCommand.PresetEvenVertical, "c(p1,p2,p3,p4)"],
    [LayoutCommand.PresetMainVertical, "r(p1,c(p2,p3,p4))"],
    [LayoutCommand.PresetMainHorizontal, "c(p1,r(p2,p3,p4))"],
    [LayoutCommand.PresetTiled, "c(r(p1,p2),r(p3,p4))"],
    [LayoutCommand.Rotate, "r(p4,p1,p2,p3)"],
    [LayoutCommand.SwapRight, "r(p2,p1,p3,p4)"],
    [LayoutCommand.FlipSplit, "c(p1,p2,p3,p4)"],
    [LayoutCommand.JoinRight, "r(p2+p1,p3,p4)"],
  ])("%s gives %s", (id, want) => {
    const after = layoutResult(id, four());
    expect(describeTree(after.dock)).toBe(want);
    expect(Object.keys(after.panes)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(after.active).toBe("p1");
  });

  test.each([
    [LayoutCommand.SwapLeft, "the first has nothing on its left"],
    [LayoutCommand.JoinLeft, "the first has nothing on its left"],
    [LayoutCommand.SwapUp, "a row has nothing above"],
    [LayoutCommand.GrowLeft, "the first has nothing on its left"],
    [LayoutCommand.BreakOut, "a group of one tab has nothing to break out"],
    [LayoutCommand.PresetEvenHorizontal, "already even horizontal"],
    [LayoutCommand.Equalize, "already equal"],
  ])("%s changes nothing (%s) and returns the same doc", (id) => {
    const doc = four();
    expect(layoutResult(id, doc)).toBe(doc);
  });

  test("break out takes the focused tab of a group with two", () => {
    const doc = docOf({ type: "split", direction: Axis.Row, sizes: [0.5, 0.5], children: [group("g1", ["a", "b"]), group("g2", ["c"])] }, "b");
    expect(describeTree(layoutResult(LayoutCommand.BreakOut, doc).dock)).toBe("r(a,b,c)");
  });

  test("next preset steps through the five and wraps, from any arrangement", () => {
    const seen: string[] = [];
    let doc = four();
    for (let at = 0; at < 6; at += 1) {
      doc = layoutResult(LayoutCommand.NextPreset, doc);
      seen.push(describeTree(doc.dock));
    }
    expect(seen).toEqual(["c(p1,p2,p3,p4)", "r(p1,c(p2,p3,p4))", "c(p1,r(p2,p3,p4))", "c(r(p1,p2),r(p3,p4))", "r(p1,p2,p3,p4)", "c(p1,p2,p3,p4)"]);
  });

  test("currentPreset names the arrangement, or none for a custom one", () => {
    expect(currentPreset(applyPreset(four(), LayoutPreset.Tiled))).toBe(LayoutPreset.Tiled);
    expect(currentPreset(layoutResult(LayoutCommand.SwapRight, layoutResult(LayoutCommand.GrowRight, four())))).toBeNull();
  });
});

describe("on one pane", () => {
  test.each(LAYOUT_COMMANDS.map((one) => [one.id]))("%s changes nothing", (id) => {
    expect(layoutResult(id, alone)).toBe(alone);
  });

  test.each([
    [LayoutCommand.PresetTiled, ONE_GROUP_REASON],
    [LayoutCommand.Rotate, ONE_GROUP_REASON],
    [LayoutCommand.FlipSplit, ONE_GROUP_REASON],
    [LayoutCommand.BreakOut, SINGLE_TAB_REASON],
  ])("%s says why it is unavailable", (id, reason) => {
    expect(layoutUnavailable(id, alone)).toBe(reason);
    expect(layoutUnavailable(id, four())).toBeNull();
  });
});
