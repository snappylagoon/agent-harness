import { describe, expect, test } from "bun:test";

import { DockCommand } from "@agent-harness/app/features/layout/Constants";
import { KeyHandler, resolveKey } from "@agent-harness/app/features/layout/KeyRouting";
import type { KeyContext } from "@agent-harness/app/features/layout/KeyRouting";
import { DEFAULT_BINDINGS, DOCK_KEYMAP, RESERVED_APP_CHORDS, acceptedOverrides, bindingsWith, commandOfKey, conflictsOf, restoresOnEscape, validateChord } from "@agent-harness/app/features/layout/Keymap";

// The dock keymap: one table, no two commands on a key; reopen uses Ctrl+Shift+T.

const key = (name: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = { ctrlKey: true, altKey: true }) => ({
  key: name,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

describe("the dock keymap", () => {
  test("every command has one key and every key one command", () => {
    expect(new Set(DOCK_KEYMAP.map((binding) => binding.keys)).size).toBe(DOCK_KEYMAP.length);
    expect(DOCK_KEYMAP.map((binding) => binding.id).sort()).toEqual(Object.values(DockCommand).sort());
  });

  test.each([
    ["r", DockCommand.SplitRight],
    ["D", DockCommand.SplitDown],
    ["w", DockCommand.ClosePane],
    ["ArrowLeft", DockCommand.FocusLeft],
    ["ArrowRight", DockCommand.FocusRight],
    ["ArrowUp", DockCommand.FocusUp],
    ["ArrowDown", DockCommand.FocusDown],
    ["n", DockCommand.FocusNext],
    ["m", DockCommand.ToggleMaximize],
    ["b", DockCommand.OpenBrowser],
    ["c", DockCommand.OpenChanges],
    ["j", DockCommand.JumpNextBlocked],
    ["y", DockCommand.ShowNeedsYou],
    ["l", DockCommand.NextPreset],
    ["e", DockCommand.Equalize],
    ["o", DockCommand.Rotate],
  ])("Ctrl+Alt+%s is %s", (name, id) => {
    expect(commandOfKey(key(name))).toBe(id);
  });

  // swap takes Shift with the arrow, grow Shift with the vim letter; a Shift chord and its plain twin are two commands
  test.each([
    ["ArrowLeft", DockCommand.SwapLeft, DockCommand.FocusLeft],
    ["ArrowRight", DockCommand.SwapRight, DockCommand.FocusRight],
    ["ArrowUp", DockCommand.SwapUp, DockCommand.FocusUp],
    ["ArrowDown", DockCommand.SwapDown, DockCommand.FocusDown],
    ["H", DockCommand.GrowLeft, null],
    ["L", DockCommand.GrowRight, DockCommand.NextPreset],
    ["K", DockCommand.GrowUp, null],
    ["J", DockCommand.GrowDown, DockCommand.JumpNextBlocked],
  ])("Ctrl+Alt+Shift+%s is %s and Ctrl+Alt+%s is %s", (name, shifted, plain) => {
    expect(commandOfKey(key(name, { ctrlKey: true, altKey: true, shiftKey: true }))).toBe(shifted);
    expect(commandOfKey(key(name))).toBe(plain);
  });

  test.each([
    ["plain typing", key("r", {})],
    ["Ctrl alone", key("r", { ctrlKey: true })],
    ["Alt alone", key("r", { altKey: true })],
    ["with Shift", key("r", { ctrlKey: true, altKey: true, shiftKey: true })],
    ["with Meta", key("r", { ctrlKey: true, altKey: true, metaKey: true })],
    ["an unbound key", key("q")],
  ])("no command for %s", (_name, event) => {
    expect(commandOfKey(event)).toBeNull();
  });

  test("reopen uses Ctrl+Shift+T; the other defaults use Ctrl+Alt", () => {
    expect(DOCK_KEYMAP.filter((binding) => binding.id !== DockCommand.ReopenClosedTab).every((binding) => binding.keys.startsWith("Ctrl+Alt+"))).toBe(true);
    expect(commandOfKey(key("T", { ctrlKey: true, shiftKey: true }))).toBe(DockCommand.ReopenClosedTab);
  });

  test.each([
    ["Escape", "p1", true],
    ["Escape", null, false],
    ["a", "p1", false],
  ])("Esc restores only a maximised pane: %s with %p", (name, maximized, restores) => {
    expect(restoresOnEscape({ key: name }, maximized)).toBe(restores);
  });
});

describe("rebinding", () => {
  test.each([
    ["Ctrl+Alt+R", true],
    ["Ctrl+Shift+X", true],
    ["Alt+F5", true],
    ["Ctrl+Alt+ArrowUp", true],
    ["R", false],
    ["Shift+R", false],
    ["Ctrl+Meta+R", false],
    ["Ctrl+Alt+Shift+", false],
    ["Ctrl+Alt+R+T", false],
    ["Ctrl+Alt+,", false],
    ["Alt+Ctrl+R", false],
    ["Ctrl+", false],
    ["", false],
  ])("validateChord(%s) is %s", (chord, valid) => {
    expect(validateChord(chord)).toBe(valid);
  });

  test("every default is valid and clashes with nothing", () => {
    expect(DOCK_KEYMAP.every((binding) => validateChord(binding.keys))).toBe(true);
    expect(conflictsOf(DEFAULT_BINDINGS, RESERVED_APP_CHORDS)).toEqual([]);
  });

  test("bindingsWith lays overrides over the defaults", () => {
    const bindings = bindingsWith({ [DockCommand.SplitRight]: "Ctrl+Alt+U" });
    expect(bindings[DockCommand.SplitRight]).toBe("Ctrl+Alt+U");
    expect(bindings[DockCommand.SplitDown]).toBe("Ctrl+Alt+D");
    expect(commandOfKey(key("u"), bindings)).toBe(DockCommand.SplitRight);
    expect(commandOfKey(key("r"), bindings)).toBeNull();
  });

  test.each([
    ["two commands on one chord", { [DockCommand.SplitRight]: "Ctrl+Alt+D" }, [{ chord: "Ctrl+Alt+D", command: DockCommand.SplitRight, other: DockCommand.SplitDown }]],
    ["a command on a reserved chord", { [DockCommand.SplitRight]: "Ctrl+B" }, [{ chord: "Ctrl+B", command: DockCommand.SplitRight, other: null }]],
    ["a free chord", { [DockCommand.SplitRight]: "Ctrl+Alt+U" }, []],
  ])("conflictsOf: %s", (_name, overrides, expected) => {
    expect(conflictsOf(bindingsWith(overrides), RESERVED_APP_CHORDS)).toEqual(expected);
  });

  test("a stored override that is invalid or clashes is ignored, the rest is kept", () => {
    expect(
      acceptedOverrides({ [DockCommand.SplitRight]: "Ctrl+Alt+U", [DockCommand.SplitDown]: "Ctrl+W", [DockCommand.ClosePane]: "x", [DockCommand.FocusNext]: "Ctrl+Alt+U", nope: "Ctrl+Alt+Q" }),
    ).toEqual({ [DockCommand.SplitRight]: "Ctrl+Alt+U" });
    expect(acceptedOverrides("junk")).toEqual({});
  });
});

// The collision matrix: (key, context) -> who gets it. A focused terminal keeps every key but its escape set.
const ctx = (terminalFocused: boolean, more: Partial<KeyContext> = {}): KeyContext => ({ terminalFocused, dialogOpen: false, editableFocused: false, ...more });
const ctrl = { ctrlKey: true };

describe("the key collision matrix", () => {
  test("no default dock chord is a reserved app chord", () => {
    expect(DOCK_KEYMAP.filter((binding) => RESERVED_APP_CHORDS.includes(binding.keys))).toEqual([]);
  });

  test.each([
    ["Ctrl+B", key("b", ctrl), false, KeyHandler.App],
    ["Ctrl+B", key("b", ctrl), true, KeyHandler.Terminal],
    ["Ctrl+K", key("k", ctrl), false, KeyHandler.App],
    ["Ctrl+K", key("k", ctrl), true, KeyHandler.App],
    ["Cmd+K", key("k", { metaKey: true }), false, KeyHandler.App],
    ["Alt+ArrowLeft", key("ArrowLeft", { altKey: true }), false, KeyHandler.App],
    ["Alt+ArrowLeft", key("ArrowLeft", { altKey: true }), true, KeyHandler.Terminal],
    ["Ctrl+W", key("w", ctrl), false, KeyHandler.App],
    ["Ctrl+W", key("w", ctrl), true, KeyHandler.Terminal],
    ["plain typing", key("a", {}), false, KeyHandler.None],
    ["plain typing", key("a", {}), true, KeyHandler.Terminal],
  ])("%s with terminalFocused %p goes to %s", (_name, event, terminalFocused, handler) => {
    expect(resolveKey(event, ctx(terminalFocused)).handler).toBe(handler);
  });

  const inEscapeSet: readonly DockCommand[] = [DockCommand.ReopenClosedTab, DockCommand.FocusLeft, DockCommand.FocusRight, DockCommand.FocusUp, DockCommand.FocusDown, DockCommand.FocusNext, DockCommand.JumpNextBlocked, DockCommand.ShowNeedsYou];

  test.each(DOCK_KEYMAP.map((binding) => [binding.id, binding.keys] as const))("dock default %s (%s): the dock outside a terminal, the terminal unless it escapes", (id, chord) => {
    const parts = chord.split("+");
    const event = key(parts[parts.length - 1]!, { ctrlKey: parts.includes("Ctrl"), altKey: parts.includes("Alt"), shiftKey: parts.includes("Shift") });
    expect(resolveKey(event, ctx(false))).toEqual({ handler: KeyHandler.Dock, command: id });
    expect(resolveKey(event, ctx(true))).toEqual(inEscapeSet.includes(id) ? { handler: KeyHandler.Dock, command: id } : { handler: KeyHandler.Terminal });
  });

  test("a dialog keeps its keys", () => {
    expect(resolveKey(key("r"), ctx(false, { dialogOpen: true })).handler).toBe(KeyHandler.None);
  });

  test("a rebound chord routes, the old one does not", () => {
    const bindings = bindingsWith({ [DockCommand.SplitRight]: "Ctrl+Alt+U" });
    expect(resolveKey(key("u"), ctx(false), bindings)).toEqual({ handler: KeyHandler.Dock, command: DockCommand.SplitRight });
    expect(resolveKey(key("r"), ctx(false), bindings).handler).toBe(KeyHandler.None);
  });
});
