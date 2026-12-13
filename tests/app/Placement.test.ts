import { describe, expect, test } from "bun:test";

import { PANE_PLACEMENTS, PanePlacement } from "@agent-harness/protocol/PanePlacement";

import { Axis, LayoutScopeKind, MAX_CHAT_PANES, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { fromDockview, toDockview } from "@agent-harness/app/features/layout/DockviewAdapter";
import { groupsOf, normalize, openTerminalPane, pluginPaneId } from "@agent-harness/app/features/layout/Layout";
import type { DockTree, LayoutDoc } from "@agent-harness/app/features/layout/Layout";
import { parsePlacement, placePane, placePluginPane } from "@agent-harness/app/features/layout/Placement";
import { DEFAULT_PANE } from "@agent-harness/app/features/layout/PaneContext";
import { paneApiFor } from "@agent-harness/app/modules/ModuleEntry";
import { showTerminalInDoc } from "@agent-harness/app/features/terminal/OpenTerminal";

// Placing a new pane (pure): beside, below, as a tab, in a new group; against the focused group or a given pane; the cap of 8 chat panes; focus.

const scope = { kind: LayoutScopeKind.Global, id: "" } as const;
const group = (id: string, tabs: string[]): DockTree => ({ type: "group", id, tabs, active: tabs[0] ?? null });
const row = (...children: DockTree[]): DockTree => ({ type: "split", direction: Axis.Row, sizes: children.map(() => 1 / children.length), children });
const col = (...children: DockTree[]): DockTree => ({ type: "split", direction: Axis.Column, sizes: children.map(() => 1 / children.length), children });
const doc = (dock: DockTree, active: string | null, kind: PaneKind = PaneKind.Terminal): LayoutDoc =>
  normalize({ v: 1, scope, dock, panes: Object.fromEntries(groupsOf(dock).flatMap((one) => one.tabs).map((id) => [id, { kind, ...(kind === PaneKind.Chat ? { sessionId: `s-${id}` } : {}) }])), active });

/** The tree as text: `a+b` is a group of two tabs, `row(...)` and `col(...)` are splits. */
const shape = (tree: DockTree): string => (tree.type === "group" ? tree.tabs.join("+") : `${tree.direction === Axis.Row ? "row" : "col"}(${tree.children.map(shape).join(",")})`);
const N = { kind: PaneKind.Terminal } as const;

const single = doc(group("g1", ["a"]), "a");
const inRow = doc(row(group("g1", ["a"]), group("g2", ["b"])), "a");
const inCol = doc(col(group("g1", ["a"]), group("g2", ["b"])), "a");
const nested = doc(row(group("g1", ["a"]), col(group("g2", ["b"]), group("g3", ["c"]))), "b");

describe("placePane by placement and tree shape", () => {
  test.each([
    ["a single group", single, PanePlacement.Beside, "row(a,n)"],
    ["a single group", single, PanePlacement.Below, "col(a,n)"],
    ["a single group", single, PanePlacement.Tab, "a+n"],
    ["a single group", single, PanePlacement.NewGroup, "row(a,n)"],
    ["a row, focus on the first", inRow, PanePlacement.Beside, "row(a,n,b)"],
    ["a row, focus on the first", inRow, PanePlacement.Below, "row(col(a,n),b)"],
    ["a row, focus on the first", inRow, PanePlacement.Tab, "row(a+n,b)"],
    ["a row, focus on the first", inRow, PanePlacement.NewGroup, "row(a,n,b)"],
    ["a column, focus on the first", inCol, PanePlacement.Beside, "col(row(a,n),b)"],
    ["a column, focus on the first", inCol, PanePlacement.Below, "col(a,n,b)"],
    ["a column, focus on the first", inCol, PanePlacement.Tab, "col(a+n,b)"],
    ["a column, focus on the first", inCol, PanePlacement.NewGroup, "col(row(a,n),b)"],
    ["a nested tree, focus on b", nested, PanePlacement.Beside, "row(a,col(row(b,n),c))"],
    ["a nested tree, focus on b", nested, PanePlacement.Below, "row(a,col(b,n,c))"],
    ["a nested tree, focus on b", nested, PanePlacement.Tab, "row(a,col(b+n,c))"],
  ])("%s, %s", (_name, start, placement, expected) => {
    const after = placePane(start, "n", N, placement);
    expect(shape(after.dock)).toBe(expected);
    expect(after.active).toBe("n");
    expect(groupsOf(after.dock).find((one) => one.tabs.includes("n"))?.active).toBe("n");
    expect(after.panes["n"]).toEqual(N);
    expect(normalize(after)).toEqual(after);
    expect(fromDockview(toDockview(after), after)).toEqual(after);
  });

  test.each(PANE_PLACEMENTS)("%s in an empty dock gives one group with the pane", (placement) => {
    const after = placePane(doc(group("g1", []), null), "n", N, placement);
    expect(shape(after.dock)).toBe("n");
    expect(after.active).toBe("n");
  });

  test.each([
    ["beside the pane b", PanePlacement.Beside, "row(a,b,n)"],
    ["below the pane b", PanePlacement.Below, "row(a,col(b,n))"],
    ["as a tab of the group of b", PanePlacement.Tab, "row(a,b+n)"],
  ])("near: %s", (_name, placement, expected) => {
    expect(shape(placePane(inRow, "n", N, placement, "b").dock)).toBe(expected);
  });

  test("a near pane that is not in the layout falls back to the focused group", () => {
    expect(shape(placePane(inRow, "n", N, PanePlacement.Tab, "ghost").dock)).toBe("row(a+n,b)");
  });

  test.each(PANE_PLACEMENTS)("%s of a pane that exists only focuses it", (placement) => {
    const after = placePane(inRow, "b", N, placement);
    expect(shape(after.dock)).toBe(shape(inRow.dock));
    expect(after.active).toBe("b");
  });
});

describe("the cap of chat panes", () => {
  const chats = (count: number): LayoutDoc => doc(row(...Array.from({ length: count }, (_, at) => group(`g${at + 1}`, [`c${at}`]))), "c0", PaneKind.Chat);
  const chat = { kind: PaneKind.Chat, sessionId: "new" } as const;

  test.each(PANE_PLACEMENTS)("%s: a chat identity is retained beyond the live render budget", (placement) => {
    const full = chats(MAX_CHAT_PANES);
    expect(placePane(full, "n", chat, placement).panes["n"]).toEqual(chat);
  });

  test.each(PANE_PLACEMENTS)("%s: the last chat under the cap is placed", (placement) => {
    expect(placePane(chats(MAX_CHAT_PANES - 1), "n", chat, placement).panes["n"]).toEqual(chat);
  });

  test.each(PANE_PLACEMENTS)("%s: a terminal is placed at the cap", (placement) => {
    expect(placePane(chats(MAX_CHAT_PANES), "n", N, placement).panes["n"]).toEqual(N);
  });
});

describe("callers", () => {
  test.each([
    ["a closed list", "below", PanePlacement.Below],
    ["new_group", "new_group", PanePlacement.NewGroup],
    ["a name that is not in it", "left", null],
    ["a hyphen spelling", "new-group", null],
    ["not text", 3, null],
  ])("parsePlacement: %s", (_name, value, expected) => {
    expect(parsePlacement(value)).toBe(expected);
  });

  const fields = { cwd: "/w", title: "dev" };
  test("Show terminal without a placement is today's open beside", () => {
    expect(showTerminalInDoc(single, "t1", fields)).toEqual(openTerminalPane(single, "t1", fields));
  });

  test("Show terminal with a placement uses it; an open pane is only focused", () => {
    const tabbed = showTerminalInDoc(single, "t1", fields, PanePlacement.Tab);
    expect(shape(tabbed.dock)).toBe("a+terminal:t1");
    expect(tabbed.panes["terminal:t1"]).toEqual({ kind: PaneKind.Terminal, terminalId: "t1", cwd: "/w", title: "dev" });
    expect(shape(showTerminalInDoc(tabbed, "t1", fields, PanePlacement.Below).dock)).toBe("a+terminal:t1");
  });

  test("a plugin pane is one per entry and keeps its title", () => {
    const placed = placePluginPane(single, "own/notes", PanePlacement.Below, "Notes", "a");
    expect(shape(placed.dock)).toBe(`col(a,${pluginPaneId("own/notes")})`);
    expect(placed.panes[pluginPaneId("own/notes")]).toEqual({ kind: PaneKind.Plugin, pluginEntry: "own/notes", title: "Notes" });
    expect(placePluginPane(placed, "own/notes", PanePlacement.Tab, "Notes")).toEqual({ ...placed, dock: placed.dock, active: pluginPaneId("own/notes") });
  });
});

describe("api.pane.open", () => {
  const opened = (options: { entry: string; placement?: string }): unknown[] => {
    const calls: unknown[] = [];
    const actions = { close: () => undefined, setTitle: () => undefined, setUrl: () => undefined, openPlugin: (entry: string, placement: string) => calls.push([entry, placement]) };
    paneApiFor("own", "own/notes", { ...DEFAULT_PANE, paneId: "plugin:own/notes", actions }).open(options);
    return calls;
  };

  test.each([
    ["no placement is beside", { entry: "log" }, [["own/log", PanePlacement.Beside]]],
    ["a placement", { entry: "log", placement: "tab" }, [["own/log", PanePlacement.Tab]]],
    ["an unknown placement is ignored", { entry: "log", placement: "left" }, []],
    ["an empty entry is ignored", { entry: "" }, []],
  ])("%s, always inside the plugin's own entries", (_name, options, expected) => {
    expect(opened(options)).toEqual(expected);
  });
});
