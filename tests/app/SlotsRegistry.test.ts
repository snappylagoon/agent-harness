import { describe, expect, test } from "bun:test";

import { contributionsOf } from "@agent-harness/app/slots/Manifest";
import { readEntry } from "@agent-harness/app/slots/Narrow";
import { UiSlot, createSlotRegistry } from "@agent-harness/app/slots/Slots";
import type { AnyContribution } from "@agent-harness/app/slots/Slots";

// The registry's contract-4 rules (docs/specs/UI_SLOTS.md, "Contract 4") and how a manifest entry becomes a contribution. The React side is in
// ManifestUi.tsx.

const NAV = UiSlot.AppNavItem;
const COMPOSER = UiSlot.ChatComposer;
const mine = (id: string, extra: Partial<AnyContribution> = {}): AnyContribution => ({ slot: NAV, id, order: 10, render: () => null, ...extra });
const ids = (list: readonly { readonly id: string }[]): string[] => list.map((item) => item.id);
const quiet = () => createSlotRegistry(() => undefined);

describe("hidden and replaces", () => {
  test.each([
    ["a plugin entry names a route button", "app/models", true],
    ["a protected built-in", "app/settings", false],
    ["an id that is not a built-in's", "other/thing", true],
  ])("%s: taken out = %p", (_name, target, taken) => {
    const registry = quiet();
    registry.replaceOwner("plug", [mine("plug/hide", { hidden: true, replaces: target })]);
    expect(registry.replaced(NAV, {}).has(target)).toBe(taken);
  });

  test("a hidden entry itself is not listed", () => {
    const registry = quiet();
    registry.replaceOwner("plug", [mine("plug/hide", { hidden: true, replaces: "app/models" }), mine("plug/shown")]);
    expect(ids(registry.list(NAV, {}))).toEqual(["plug/shown"]);
  });

  test("an id held in another slot does not shield the route button of that name", () => {
    const registry = quiet();
    registry.register({ slot: UiSlot.SettingsTab, id: "app/models", order: 1, render: () => null });
    registry.replaceOwner("plug", [mine("plug/hide", { hidden: true, replaces: "app/models" })]);
    expect(registry.replaced(NAV, {}).has("app/models")).toBe(true);
  });

  test("a registered built-in is replaced only when it is replaceable", () => {
    const registry = quiet();
    registry.register(mine("app/plain") as never);
    registry.register(mine("app/soft", { replaceable: true }) as never);
    registry.replaceOwner("plug", [mine("plug/a", { replaces: "app/plain" }), mine("plug/b", { replaces: "app/soft" })]);
    expect(ids(registry.list(NAV, {}))).toEqual(["app/plain", "plug/a", "plug/b"]);
  });
});

describe("a slot that shows one entry", () => {
  const composer = (id: string, extra: Partial<AnyContribution> = {}): AnyContribution => mine(id, { slot: COMPOSER, ...extra });

  test("a built-in that is not replaceable always wins", () => {
    const registry = quiet();
    registry.register(composer("app/composer") as never);
    registry.replaceOwner("plug", [composer("plug/mine", { priority: -5 })]);
    expect(ids(registry.list(COMPOSER, {}))).toEqual(["app/composer"]);
  });

  test("a replaceable built-in gives way to the plugin entry with the lowest priority; a tie goes to the first by order and id", () => {
    const registry = quiet();
    registry.register(composer("app/composer", { replaceable: true }) as never);
    registry.replaceOwner("b", [composer("b/x", { priority: 1 })]);
    registry.replaceOwner("a", [composer("a/x", { priority: 1 }), composer("a/low", { priority: -1 })]);
    expect(ids(registry.list(COMPOSER, {}))).toEqual(["a/low"]);
    registry.replaceOwner("a", [composer("a/x", { priority: 1 })]);
    expect(ids(registry.list(COMPOSER, {}))).toEqual(["a/x"]);
  });
});

describe("keyed renderers and groups", () => {
  test("a renderer for one tool comes before the generic one", () => {
    const registry = quiet();
    registry.replaceOwner("plug", [mine("plug/generic", { slot: UiSlot.TurnPartTool, order: 1 }), mine("plug/lookup", { slot: UiSlot.TurnPartTool, order: 5, key: "lookup" })]);
    expect(ids(registry.list(UiSlot.TurnPartTool, {}, "lookup"))).toEqual(["plug/lookup", "plug/generic"]);
    expect(ids(registry.list(UiSlot.TurnPartTool, {}, "other"))).toEqual(["plug/generic"]);
  });

  test("an entry with `after` sits right behind its target", () => {
    const registry = quiet();
    registry.register(mine("app/one", { order: 1 }) as never);
    registry.register(mine("app/two", { order: 2 }) as never);
    registry.replaceOwner("plug", [mine("plug/late", { order: 50, after: "app/one" })]);
    expect(ids(registry.list(NAV, {}))).toEqual(["app/one", "plug/late", "app/two"]);
  });
});

describe("a served entry as contributions", () => {
  const view = (entry: Record<string, unknown>) => ({ id: "demo/it", owner: "demo", entry });

  test.each([
    ["a nav command is a nav item and a palette item", { slot: "app.nav.item", kind: "command", title: "Go", action: { type: "navigate", to: "/models" } }, [NAV, UiSlot.PaletteItem]],
    ["a palette command is one palette item", { slot: "app.palette.item", kind: "command", title: "Go", action: { type: "navigate", to: "/models" } }, [UiSlot.PaletteItem]],
    ["a screen in the nav is one nav item", { slot: "app.nav.item", kind: "screen", title: "S", layout: "stack", sections: [{ blocks: [{ kind: "markdown", text: "x" }] }] }, [NAV]],
    ["a panel in the right sidebar", { slot: "app.sidebar.right", kind: "panel", title: "P", blocks: [{ kind: "markdown", text: "x" }] }, [UiSlot.AppSidebarRight]],
    ["a floating panel", { slot: "app.floating", kind: "panel", title: "P", blocks: [{ kind: "markdown", text: "x" }], default_position: { x: 10, y: 20 } }, [UiSlot.AppFloating]],
    ["a composer panel", { slot: "chat.composer", kind: "panel", title: "P", blocks: [{ kind: "markdown", text: "x" }] }, [COMPOSER]],
  ])("%s", (_name, entry, slots) => {
    expect(contributionsOf(view({ order: 1, ...entry })).map((item) => item.slot)).toEqual(slots);
  });

  test("a floating panel keeps its default position and the entry's placement fields", () => {
    const [made] = contributionsOf(view({ order: 1, slot: "app.floating", kind: "panel", title: "P", blocks: [{ kind: "markdown", text: "x" }], default_position: { x: 10, y: 20 }, priority: -2, hidden: true, place: "end", after: "app/x", replaces: "app/y" }));
    expect(made).toMatchObject({ defaultPosition: { x: 10, y: 20 }, priority: -2, hidden: true, place: "end", after: "app/x", replaces: "app/y" });
  });
});

describe("narrowing the new shapes", () => {
  const panel = (block: unknown) => ({ order: 1, slot: "app.sidebar.right", kind: "panel", title: "P", blocks: [block] });

  test.each([
    ["a source that is not a data method", panel({ kind: "list", source: { method: "turns.start" } })],
    ["an interval that is not a number", panel({ kind: "list", source: { method: "sessions.list", refresh: "often" } })],
    ["a navigate action to an address", { order: 1, slot: "app.palette.item", kind: "command", title: "Go", action: { type: "navigate", to: "//evil.example" } }],
    ["a navigate action that leaves the app", { order: 1, slot: "app.palette.item", kind: "command", title: "Go", action: { type: "navigate", to: "/a/../b" } }],
    ["a list as an entry of its own", { order: 1, slot: "chat.thread.after", kind: "list", items: [{ title: "x" }] }],
  ])("%s is skipped", (_name, entry) => {
    expect(readEntry(entry, () => undefined)).toBeNull();
  });

  test("an interval is clamped to the contract's range", () => {
    const entry = readEntry(panel({ kind: "stat", label: "n", source: { method: "sessions.list", refresh: 1 } }));
    expect(entry).toMatchObject({ blocks: [{ source: { refresh: 5 } }] });
  });
});
