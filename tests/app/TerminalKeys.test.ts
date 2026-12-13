import { describe, expect, test } from "bun:test";

import { NO_ESCAPE, isSearchChord, routeKey } from "@agent-harness/app/features/terminal/TerminalKeys";
import type { EscapeState } from "@agent-harness/app/features/terminal/TerminalKeys";
import { windowsBuildOf } from "@agent-harness/app/features/terminal/Xterm";
import { DOCK_KEYMAP } from "@agent-harness/app/features/layout/Keymap";

// Who gets a key while a terminal has the keyboard: the terminal, except the documented escape set (docs/APP.md).

const key = (key: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean } = {}) => ({ key, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift, metaKey: !!mods.meta });

describe("terminal key capture", () => {
  const cases: readonly { name: string; event: ReturnType<typeof key>; to: "terminal" | "app" }[] = [
    { name: "Ctrl+B (the sidebar's) is the shell's", event: key("b", { ctrl: true }), to: "terminal" },
    { name: "Ctrl+K (the palette's) is the shell's", event: key("k", { ctrl: true }), to: "terminal" },
    { name: "Ctrl+W (close) is the shell's", event: key("w", { ctrl: true }), to: "terminal" },
    { name: "Alt+Left (back) is the shell's", event: key("ArrowLeft", { alt: true }), to: "terminal" },
    { name: "Ctrl+C is the shell's", event: key("c", { ctrl: true }), to: "terminal" },
    { name: "plain typing is the shell's", event: key("a"), to: "terminal" },
    { name: "Ctrl+Alt+R (split right) reaches the app", event: key("r", { ctrl: true, alt: true }), to: "app" },
    { name: "Ctrl+Alt+ArrowLeft (focus left) reaches the app", event: key("ArrowLeft", { ctrl: true, alt: true }), to: "app" },
    { name: "Ctrl+Alt+M (maximise) reaches the app", event: key("m", { ctrl: true, alt: true }), to: "app" },
    { name: "Ctrl+Alt plus a key outside the table is the shell's", event: key("q", { ctrl: true, alt: true }), to: "terminal" },
  ];
  test.each(cases)("$name", ({ event, to }) => {
    expect(routeKey(event, NO_ESCAPE, 0).to).toBe(to);
  });

  test("every chord of the dock keymap reaches the app", () => {
    for (const binding of DOCK_KEYMAP) {
      const parts = binding.keys.split("+");
      const event = key(parts[parts.length - 1]!, { ctrl: true, alt: true, shift: parts.includes("Shift") });
      expect(routeKey(event, NO_ESCAPE, 0).to).toBe("app");
    }
  });

  test("Escape once goes to the shell, twice within the window leaves, a late second one starts again", () => {
    const first = routeKey(key("Escape"), NO_ESCAPE, 1_000);
    expect(first.to).toBe("terminal");
    expect(routeKey(key("Escape"), first.next, 1_300).to).toBe("leave");
    const late = routeKey(key("Escape"), first.next, 2_000);
    expect(late.to).toBe("terminal");
    expect((late.next as EscapeState).escapeAt).toBe(2_000);
  });

  test("another key between two Escapes forgets the first", () => {
    const first = routeKey(key("Escape"), NO_ESCAPE, 1_000);
    const between = routeKey(key("a"), first.next, 1_100);
    expect(routeKey(key("Escape"), between.next, 1_200).to).toBe("terminal");
  });

  test("the search chord is Ctrl+Shift+F, not Ctrl+F", () => {
    expect(isSearchChord(key("F", { ctrl: true, shift: true }))).toBe(true);
    expect(isSearchChord(key("f", { ctrl: true }))).toBe(false);
  });
});

describe("windows build for xterm", () => {
  test.each([
    { version: "15.0.0", build: 22_631 },
    { version: "13.0.0", build: 22_631 },
    { version: "10.0.0", build: 19_045 },
    { version: undefined, build: 19_045 },
  ])("platform version $version is build $build", ({ version, build }) => {
    expect(windowsBuildOf(version)).toBe(build);
  });
});
