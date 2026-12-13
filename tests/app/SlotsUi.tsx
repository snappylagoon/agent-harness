import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";

import { CRASH_LIMIT } from "@agent-harness/app/slots/Crashes";
import { getSession, resetSession, setActions } from "@agent-harness/app/slots/Session";

import { Slot, SlotsProvider } from "@agent-harness/app/slots/Slot";
import { UiSlot, createSlotRegistry } from "@agent-harness/app/slots/Slots";

import { Command, CommandItem, CommandList } from "@/components/ui/command";
import { registerBuiltins } from "@agent-harness/app/slots/Builtins";

import { cleanup, fireEvent, render } from "./Dom";

// The slot in the DOM: entries render in order, a plugin's entry appears when it registers (no reload), and an entry that throws leaves a placeholder that names its plugin.
// Registered by `Ui.test.tsx`.

const NAV = UiSlot.AppNavItem;
const item = (id: string, order: number, text: string, fail = false) => ({
  slot: NAV,
  id,
  order,
  render: () => {
    if (fail) {
      throw new Error("broken entry");
    }
    return <span data-testid="entry">{text}</span>;
  },
});
const texts = (view: ReturnType<typeof render>): string[] => view.queryAllByTestId("entry").map((node) => node.textContent ?? "");

export function slotTests(): void {
  afterEach(() => {
    cleanup();
    resetSession();
  });

  describe("slots", () => {
    test("entries show in order, and one registered later appears in its place", () => {
      const registry = createSlotRegistry();
      registry.register(item("app/b", 20, "B"));
      registry.register(item("app/a", 10, "A"));
      const view = render(
        <SlotsProvider registry={registry}>
          <Slot slot={NAV} ctx={{ activeRoute: null }} />
        </SlotsProvider>,
      );
      expect(texts(view)).toEqual(["A", "B"]);
      act(() => void registry.register(item("acme/mid", 15, "Mid")));
      expect(texts(view)).toEqual(["A", "Mid", "B"]);
    });

    test("an entry that throws leaves the others and the page standing", () => {
      const registry = createSlotRegistry();
      registry.register(item("app/a", 10, "A"));
      registry.register(item("acme/bad", 15, "", true));
      registry.register(item("app/c", 20, "C"));
      const logged = spyOn(console, "error").mockImplementation(() => {});
      try {
        const view = render(
          <SlotsProvider registry={registry}>
            <Slot slot={NAV} ctx={{ activeRoute: null }} />
          </SlotsProvider>,
        );
        expect(texts(view)).toEqual(["A", "C"]);
        expect(logged.mock.calls.some((call) => String(call[0]).includes("acme/bad"))).toBe(true);
      } finally {
        logged.mockRestore();
      }
    });

    const broken = () => {
      const registry = createSlotRegistry();
      registry.register(item("ui-plugins/acme.bad", 15, "", true));
      return render(
        <SlotsProvider registry={registry}>
          <Slot slot={NAV} ctx={{ activeRoute: null }} />
        </SlotsProvider>,
      );
    };

    test("an entry that throws shows a placeholder with its plugin and a Retry that refetches", () => {
      const retry = mock(() => {});
      setActions({ retry, disable: async () => {} });
      const logged = spyOn(console, "error").mockImplementation(() => {});
      try {
        const view = broken();
        const placeholder = view.container.querySelector("[data-ui-placeholder]")!;
        expect(placeholder.getAttribute("data-ui-placeholder")).toBe("ui-plugins");
        expect(placeholder.textContent).toContain("broken entry");
        expect(placeholder.querySelector("a")?.getAttribute("href")).toContain("settings");
        fireEvent.click(view.getByRole("button", { name: "Retry" }));
        expect(retry).toHaveBeenCalledTimes(1);
      } finally {
        logged.mockRestore();
      }
    });

    test("the crash counter turns the plugin off at the third crash, and not before", () => {
      const disable = mock(async (_id: string) => {});
      setActions({ retry: () => {}, disable });
      const logged = spyOn(console, "error").mockImplementation(() => {});
      try {
        for (let crash = 1; crash <= CRASH_LIMIT; crash += 1) {
          broken();
          expect(disable).toHaveBeenCalledTimes(crash < CRASH_LIMIT ? 0 : 1);
          cleanup();
        }
        expect(disable.mock.calls[0]![0]).toBe("acme");
        expect(getSession().turnedOff).toEqual(["acme"]);
      } finally {
        logged.mockRestore();
      }
    });

    test("the palette slot holds the built-in actions, and a plugin's item joins them", () => {
      const registry = createSlotRegistry();
      registerBuiltins(registry);
      registry.replaceOwner("acme", [{ slot: UiSlot.PaletteItem, id: "acme/hello", order: 5, render: () => <CommandItem value="Say hello">Say hello</CommandItem> }]);
      const ctx = { run: (act: () => void) => act(), theme: "light" as const, setTheme: () => undefined };
      const view = render(
        <SlotsProvider registry={registry}>
          <Command>
            <CommandList>
              <Slot slot={UiSlot.PaletteItem} ctx={ctx} />
            </CommandList>
          </Command>
        </SlotsProvider>,
      );
      expect(view.queryAllByRole("option").map((node) => node.textContent?.replace(/to dark$/, ""))).toEqual(["New session", "Say hello", "Toggle theme"]);
      expect(registry.list(UiSlot.PaletteItem, {}).map((entry) => entry.source)).toEqual(["builtin", "plugin", "builtin"]);
    });

    test("with no provider a slot is empty", () => {
      const view = render(<Slot slot={NAV} ctx={{ activeRoute: null }} />);
      expect(texts(view)).toEqual([]);
    });
  });
}
