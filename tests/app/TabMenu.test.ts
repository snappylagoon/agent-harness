import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { Direction, LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import type { LayoutDoc } from "@agent-harness/app/features/layout/Layout";
import { parseLayout } from "@agent-harness/app/features/layout/Layout";
import { closeOthers, isTabColor, renameTab, setTabColor, tabMenuModel, togglePinned, UNAVAILABLE_REASON } from "@agent-harness/app/features/layout/TabMenu";

const scope = { kind: LayoutScopeKind.Global, id: "" };
const chat = (sessionId: string) => ({ kind: PaneKind.Chat, sessionId, title: sessionId });
const doc = (extra: Partial<Record<string, object>> = {}): LayoutDoc => ({
  v: 1,
  scope,
  dock: { type: "group", id: "g1", tabs: ["a", "b", "c"], active: "a" },
  panes: { a: chat("a"), b: { ...chat("b"), ...extra.b }, c: { ...chat("c"), ...extra.c } },
  active: "a",
});

describe("tab menu changes", () => {
  test("pin toggles", () => {
    const pinned = togglePinned(doc(), "a");
    expect(pinned.panes.a?.pinned).toBe(true);
    expect(togglePinned(pinned, "a").panes.a?.pinned).toBeUndefined();
  });

  test.each<[string, string | null, string | undefined]>([
    ["a colour is set", "red", "red"],
    ["null clears it", null, undefined],
  ])("%s", (_name, color, expected) => {
    expect(setTabColor(doc(), "a", color as never).panes.a?.color).toBe(expected);
  });

  test.each<[string, string, string | undefined]>([
    ["a new title is kept, trimmed", "  Plan  ", "Plan"],
    ["a blank title is no change", "   ", "a"],
  ])("rename: %s", (_name, text, expected) => {
    expect(renameTab(doc(), "a", text).panes.a?.title).toBe(expected);
  });

  test("close others keeps the tab and the pinned ones", () => {
    const next = closeOthers(doc({ b: { pinned: true } }), "a");
    expect(Object.keys(next.panes).sort()).toEqual(["a", "b"]);
  });

  test("a doc with a pinned tab and a colour survives parse", () => {
    const saved = JSON.parse(JSON.stringify(togglePinned(setTabColor(doc(), "a", "blue"), "a")));
    const read = parseLayout(saved, scope);
    expect(read.panes.a?.pinned).toBe(true);
    expect(read.panes.a?.color).toBe("blue");
  });

  test("an unknown colour is not a colour", () => {
    expect(isTabColor("chartreuse")).toBe(false);
  });
});

describe("tab menu model", () => {
  test.each<[string, LayoutDoc, string, "split" | "close" | "closeOthers", string | null]>([
    ["three tabs can split", doc(), "a", "split", null],
    ["a lone tab cannot split", { ...doc(), dock: { type: "group", id: "g1", tabs: ["a"], active: "a" }, panes: { a: chat("a") } }, "a", "split", UNAVAILABLE_REASON.SingleTab],
    ["a pinned tab cannot close", doc({ b: { pinned: true } }), "b", "close", UNAVAILABLE_REASON.Pinned],
    ["an ordinary tab closes", doc(), "a", "close", null],
    ["close others is off when every other tab is pinned", doc({ b: { pinned: true }, c: { pinned: true } }), "a", "closeOthers", UNAVAILABLE_REASON.NoOthers],
  ])("%s", (_name, layout, id, entry, reason) => {
    expect(tabMenuModel(layout, id)[entry]).toBe(reason);
  });

  test("the shell-only entries say why they are unavailable", () => {
    const model = tabMenuModel(doc(), "a");
    expect([model.newWindow, model.terminal]).toEqual([UNAVAILABLE_REASON.NewWindow, UNAVAILABLE_REASON.Terminal]);
    expect(Direction.Left).toBe("left");
  });
});

describe("tab strip feather", () => {
  test("the dock tab container fades by scroll position", () => {
    const APP = ["agent", "harness", "app"].join("-");
    const css = readFileSync(new URL(`../../apps/${APP}/src/features/layout/dock-theme.css`, import.meta.url), "utf8");
    expect(css).toContain("animation-timeline: scroll(self inline)");
    expect(css).toMatch(/\.dock-theme \.dv-tabs-container,[^{]*\{[^}]*mask-image/);
  });
});

describe("tab header drop target", () => {
  test("the empty header space fills the header, so a dragged tab can be dropped on it", () => {
    const APP = ["agent", "harness", "app"].join("-");
    const css = readFileSync(new URL(`../../apps/${APP}/src/components/ui/tab-look.css`, import.meta.url), "utf8");
    expect(css).toMatch(/\.dv-tabs-and-actions-container > \.dv-void-container \{\s*align-self: stretch;/);
  });
});
