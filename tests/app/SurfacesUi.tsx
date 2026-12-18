import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { act } from "react";
import type { ReactNode } from "react";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import type { DemoUiView } from "@agent-harness/app/demo/Ui";
import { ReplaceableComposer } from "@agent-harness/app/features/surfaces/ComposerSlot";
import { clampPoint, clampWidth, sidebarEntryKey } from "@agent-harness/app/features/surfaces/Geometry";
import { resetRightSidebar } from "@agent-harness/app/features/surfaces/RightSidebarState";
import { clearPluginState, readPluginState } from "@agent-harness/app/lib/PluginState";
import { SlotsProvider } from "@agent-harness/app/slots/Slot";
import { resetSession } from "@agent-harness/app/slots/Session";
import { UiSlot, createSlotRegistry } from "@agent-harness/app/slots/Slots";
import type { ComposerSlotContext, SlotRegistry } from "@agent-harness/app/slots/Slots";

import { cleanup, fireEvent, render, waitFor, waitUntilGone } from "./Dom";

// The three plugin surfaces (docs/specs/UI_SLOTS.md, contract 4): the right sidebar, the floating layer and the replaceable composer. The sidebar and
// the floating widget are driven through the demo world (`demo.setUi`), the composer's fallbacks through a registry of its own. One behaviour each.
// Registered by `Ui.test.tsx`.

const WAIT = { timeout: 3000 };

const world = () => {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  return { demo, connection };
};
const entry = (id: string, fields: Record<string, unknown>): DemoUiView => ({ id: `demo-ui/${id}`, owner: "demo-ui", entry: fields });
const side = (id: string, title: string, text: string, order = 1): DemoUiView => entry(id, { slot: "app.sidebar.right", order, kind: "panel", title, blocks: [{ kind: "markdown", text }] });
const clock = (): DemoUiView => entry("clock", { slot: "app.floating", order: 1, kind: "panel", title: "Clock", default_position: { x: 40, y: 60 }, width: 200, blocks: [{ kind: "markdown", text: "Tick" }] });

const column = (): HTMLElement | null => document.querySelector<HTMLElement>('aside[aria-label="Right sidebar"]');
const handle = (): HTMLElement => document.querySelector<HTMLElement>('[role="separator"][aria-label="Resize the right sidebar"]')!;
const frame = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot="right-sidebar-frame"]')!;
const widget = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-surface="floating"]');
const width = (): number => Number(handle().getAttribute("aria-valuenow"));
const END = Math.min(640, Math.round(window.innerWidth * 0.6));

/** A pointer event of `type` on `target` with a position (a MouseEvent carries it; React and the window listeners read the type only). */
const pointer = (target: EventTarget, type: string, x: number, y: number): void => {
  act(() => void target.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true })));
};

const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

const chat = async (connection: Connection): Promise<string> => {
  const { session } = await connection.client.sessions.create({});
  return session.id;
};
const open = (hash: string, connection: Connection) => {
  window.location.hash = hash;
  return render(<App connection={connection} />);
};

export function surfacesTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => {
    cleanup();
    resetSession();
    clearPluginState("app", "sidebar-right");
    resetRightSidebar();
    clearPluginState("demo-ui", "floating.demo-ui/clock");
  });

  describe("geometry", () => {
    test.each([
      ["below the minimum", 100, 1000, 240],
      ["inside", 400, 1000, 400],
      ["above the maximum", 900, 2000, 640],
      ["above 60% of a narrow window", 640, 800, 480],
      ["not a number", Number.NaN, 1000, 320],
    ])("the column width, %s", (_name, wanted, viewport, expected) => {
      expect(clampWidth(wanted, viewport)).toBe(expected);
    });

    test("the open sidebar entry is mounted again for another chat or project, and kept for the same one", () => {
      expect(sidebarEntryKey("p.panel", { sessionId: "a" })).not.toBe(sidebarEntryKey("p.panel", { sessionId: "b" }));
      expect(sidebarEntryKey("p.panel", { sessionId: "a" })).not.toBe(sidebarEntryKey("p.panel", { sessionId: "a", projectId: "x" }));
      expect(sidebarEntryKey("p.panel", { sessionId: "a" })).toBe(sidebarEntryKey("p.panel", { sessionId: "a" }));
    });

    test.each([
      ["inside", { x: 10, y: 20 }, { x: 10, y: 20 }],
      ["left of and above the window", { x: -50, y: -5 }, { x: 0, y: 0 }],
      ["past the right and bottom edges", { x: 900, y: 700 }, { x: 800, y: 600 }],
    ])("the widget position, %s", (_name, wanted, expected) => {
      expect(clampPoint(wanted, { width: 200, height: 100 }, { width: 1000, height: 700 })).toEqual(expected);
    });
  });

  describe("the right sidebar", () => {
    test("is not there when no plugin puts an entry in it", async () => {
      const { connection } = world();
      const view = open(`#/sessions/${await chat(connection)}`, connection);
      await waitFor(() => view.getByLabelText("Message"), WAIT);
      expect(column()).toBeNull();
    });

    test("is not there beside a screen with no session or project", async () => {
      const { demo, connection } = world();
      demo.setUi([side("notes", "Notes", "Hello side")]);
      const view = open("#/models", connection);
      await view.findByText("Models and prices", { exact: false });
      expect(column()).toBeNull();
    });

    test("shows its entries as tabs, and a tab shows its own panel", async () => {
      const { demo, connection } = world();
      demo.setUi([side("notes", "Notes", "Hello side"), side("todo", "Todo", "Buy milk", 2)]);
      const view = open(`#/sessions/${await chat(connection)}`, connection);
      await view.findByRole("tab", { name: "Notes" });
      await view.findByText("Hello side");
      fireEvent.click(view.getByRole("tab", { name: "Todo" }));
      await view.findByText("Buy milk");
      expect(view.queryByText("Hello side")).toBeNull();
    });

    test("a single entry names the fixed header without a tab strip and keeps its panel title", async () => {
      const { demo, connection } = world();
      demo.setUi([side("notes", "Notes", "Hello side")]);
      const view = open(`#/sessions/${await chat(connection)}`, connection);
      await view.findByText("Hello side");
      expect(view.queryByRole("tablist", { name: "Right sidebar tabs" })).toBeNull();
      expect(column()!.querySelector('[data-slot="right-sidebar-header"]')!.textContent).toBe("Notes");
      expect(view.getAllByRole("heading", { name: "Notes" })).toHaveLength(1);
    });

    test("keeps its width, its open state and its tab across a remount", async () => {
      const { demo, connection } = world();
      demo.setUi([side("notes", "Notes", "Hello side"), side("todo", "Todo", "Buy milk", 2)]);
      const id = await chat(connection);
      let view = open(`#/sessions/${id}`, connection);
      await view.findByText("Hello side");
      fireEvent.keyDown(handle(), { key: "ArrowLeft" });
      expect(width()).toBe(336);
      fireEvent.click(view.getByRole("tab", { name: "Todo" }));
      view.unmount();
      view = open(`#/sessions/${id}`, connection);
      await view.findByText("Buy milk");
      expect(width()).toBe(336);
      fireEvent.click(view.getByRole("button", { name: "Hide the right sidebar" }));
      view.unmount();
      view = open(`#/sessions/${id}`, connection);
      await view.findByRole("button", { name: "Show the right sidebar" });
      expect(column()).toBeNull();
    });

    test.each([
      ["Home goes to the minimum", ["Home"], 240],
      ["ArrowRight at the minimum stays", ["Home", "ArrowRight"], 240],
      ["End goes to the maximum", ["End"], END],
      ["ArrowLeft at the maximum stays", ["End", "ArrowLeft"], END],
    ])("resize by key: %s", async (_name, keys, expected) => {
      const { demo, connection } = world();
      demo.setUi([side("notes", "Notes", "Hello side")]);
      const view = open(`#/sessions/${await chat(connection)}`, connection);
      await view.findByText("Hello side");
      expect(handle().getAttribute("aria-valuemin")).toBe("240");
      for (const key of keys) {
        fireEvent.keyDown(handle(), { key });
      }
      expect(width()).toBe(expected);
    });

    test("resize by pointer drag on the handle, clamped to the limits, with no width motion while dragging", async () => {
      const { demo, connection } = world();
      demo.setUi([side("notes", "Notes", "Hello side")]);
      const view = open(`#/sessions/${await chat(connection)}`, connection);
      await view.findByText("Hello side");
      pointer(handle(), "pointerdown", window.innerWidth - 320, 10);
      pointer(handle(), "pointermove", window.innerWidth - 400, 10);
      await nextFrame();
      expect(width()).toBe(400);
      expect([frame().style.width, column()!.style.width, frame().style.getPropertyValue("--right-sidebar-width")]).toEqual(["400px", "400px", "320px"]); // inline widths, not the variable
      expect(frame().hasAttribute("data-resizing")).toBe(true);
      pointer(handle(), "pointermove", window.innerWidth - 10, 10);
      await nextFrame();
      expect(width()).toBe(240);
      expect(readPluginState<{ width: number }>("app", "sidebar-right")?.width).not.toBe(240); // nothing is saved while the drag runs
      pointer(handle(), "pointerup", window.innerWidth - 10, 10);
      expect(width()).toBe(240);
      await nextFrame();
      expect(frame().hasAttribute("data-resizing")).toBe(false);
      expect(readPluginState<{ width: number }>("app", "sidebar-right")!.width).toBe(240);
    });

    test("a double click on the handle restores the default width", async () => {
      const { demo, connection } = world();
      demo.setUi([side("notes", "Notes", "Hello side")]);
      const view = open(`#/sessions/${await chat(connection)}`, connection);
      await view.findByText("Hello side");
      fireEvent.keyDown(handle(), { key: "Home" });
      fireEvent.doubleClick(handle());
      expect(width()).toBe(320);
    });

    test("the handle is outside the clipping box, so its whole hit area straddles the edge", async () => {
      const { demo, connection } = world();
      demo.setUi([side("notes", "Notes", "Hello side")]);
      const view = open(`#/sessions/${await chat(connection)}`, connection);
      await view.findByText("Hello side");
      expect(handle().parentElement).toBe(frame());
      expect(handle().className).toContain("w-4");
      expect(column()!.parentElement!.className).toContain("overflow-hidden");
    });

    test("Ctrl+Shift+B toggles the column; closed, it is a zero-width frame with nothing inside, and the main area holds the toggle", async () => {
      const { demo, connection } = world();
      demo.setUi([side("notes", "Notes", "Hello side")]);
      const view = open(`#/sessions/${await chat(connection)}`, connection);
      await view.findByText("Hello side");
      expect(frame().style.getPropertyValue("--right-sidebar-width")).toBe("320px");
      fireEvent.keyDown(window, { key: "B", ctrlKey: true, shiftKey: true });
      await waitUntilGone(column);
      expect(frame().style.width).toBe("0px");
      expect(frame().childElementCount).toBe(0);
      expect(view.getByRole("button", { name: "Show the right sidebar" }).getAttribute("data-right-sidebar-toggle")).toBe("main");
      fireEvent.keyDown(window, { key: "B", ctrlKey: true, shiftKey: true });
      await view.findByText("Hello side");
      expect(frame().style.getPropertyValue("--right-sidebar-width")).toBe("320px");
    });

    test("plain Ctrl+B leaves the right column alone", async () => {
      const { demo, connection } = world();
      demo.setUi([side("notes", "Notes", "Hello side")]);
      const view = open(`#/sessions/${await chat(connection)}`, connection);
      await view.findByText("Hello side");
      fireEvent.keyDown(window, { key: "b", ctrlKey: true });
      expect(column()).not.toBeNull();
    });

    test("re-roots when another chat is opened, with no refresh", async () => {
      const { demo, connection } = world();
      demo.setUi([side("notes", "Notes", "Chat ${session.id}")]);
      const first = await chat(connection);
      const second = await chat(connection);
      const view = open(`#/sessions/${first}`, connection);
      await view.findByText(`Chat ${first}`);
      act(() => void (window.location.hash = `#/sessions/${second}`));
      await view.findByText(`Chat ${second}`);
    });
  });

  describe("the floating layer", () => {
    test("opens at its default position", async () => {
      const { demo, connection } = world();
      demo.setUi([clock()]);
      open("#/models", connection);
      await waitFor(() => expect(widget()).not.toBeNull(), WAIT);
      expect([widget()!.style.left, widget()!.style.top, widget()!.style.width]).toEqual(["40px", "60px", "200px"]);
    });

    test("stays mounted across a route change", async () => {
      const { demo, connection } = world();
      demo.setUi([clock()]);
      open("#/models", connection);
      await waitFor(() => expect(widget()).not.toBeNull(), WAIT);
      const before = widget();
      act(() => void (window.location.hash = "#/settings"));
      await waitFor(() => expect(window.location.hash).toBe("#/settings"));
      expect(widget()).toBe(before);
    });

    test("moves by its handle, and stays inside the window", async () => {
      const { demo, connection } = world();
      demo.setUi([clock()]);
      const view = open("#/models", connection);
      const grip = await view.findByRole("button", { name: "Move Clock" });
      pointer(grip, "pointerdown", 50, 70);
      pointer(window, "pointermove", 150, 170);
      expect([widget()!.style.left, widget()!.style.top]).toEqual(["140px", "160px"]);
      pointer(window, "pointermove", 99999, -99999);
      expect([widget()!.style.left, widget()!.style.top]).toEqual([`${window.innerWidth - 200}px`, "0px"]);
      pointer(window, "pointerup", 99999, -99999);
    });

    test("moves with the arrow keys", async () => {
      const { demo, connection } = world();
      demo.setUi([clock()]);
      const view = open("#/models", connection);
      fireEvent.keyDown(await view.findByRole("button", { name: "Move Clock" }), { key: "ArrowRight" });
      expect(widget()!.style.left).toBe("56px");
    });

    test("keeps its place across a remount", async () => {
      const { demo, connection } = world();
      demo.setUi([clock()]);
      let view = open("#/models", connection);
      const grip = await view.findByRole("button", { name: "Move Clock" });
      pointer(grip, "pointerdown", 50, 70);
      pointer(window, "pointermove", 250, 270);
      pointer(window, "pointerup", 250, 270);
      view.unmount();
      view = open("#/models", connection);
      await view.findByRole("button", { name: "Move Clock" });
      expect([widget()!.style.left, widget()!.style.top]).toEqual(["240px", "260px"]);
    });

    test("goes with its plugin, and forgets its place", async () => {
      const { demo, connection } = world();
      demo.setUi([clock()]);
      const view = open("#/models", connection);
      fireEvent.keyDown(await view.findByRole("button", { name: "Move Clock" }), { key: "ArrowDown" });
      expect(readPluginState("demo-ui", "floating.demo-ui/clock")).toEqual({ x: 40, y: 76 });
      demo.setUi([]);
      await waitUntilGone(widget, WAIT);
      expect(readPluginState("demo-ui", "floating.demo-ui/clock")).toBeNull();
    });
  });

  describe("the replaceable composer", () => {
    const ctx: ComposerSlotContext = { running: false, send: async () => {} };
    const builtin = (registry: SlotRegistry) => registry.register({ slot: UiSlot.ChatComposer, id: "app/composer", order: 0, replaceable: true, render: () => null });
    const mount = (registry: SlotRegistry, given: ComposerSlotContext = ctx) =>
      render(
        <SlotsProvider registry={registry}>
          <ReplaceableComposer ctx={given} builtin={<p>built-in composer</p>} />
        </SlotsProvider>,
      );
    const plugin = (registry: SlotRegistry, render: (c: ComposerSlotContext) => ReactNode, priority = 0, id = "acme/composer") => registry.replaceOwner("acme", [{ slot: UiSlot.ChatComposer, id, order: 0, priority, render }]);

    test("shows the built-in when no plugin entry is there", () => {
      const registry = createSlotRegistry();
      builtin(registry);
      expect(mount(registry).getByText("built-in composer")).toBeTruthy();
    });

    test("a plugin entry replaces it, and gets the send of the host", async () => {
      const registry = createSlotRegistry();
      builtin(registry);
      const sent: string[] = [];
      plugin(registry, (c) => <button onClick={() => void c.send("hi", [])}>Plugin send</button>);
      const view = mount(registry, { running: false, send: async (text) => void sent.push(text) });
      fireEvent.click(view.getByText("Plugin send"));
      expect(sent).toEqual(["hi"]);
      expect(view.queryByText("built-in composer")).toBeNull();
    });

    test("the entry with the lowest priority wins", () => {
      const registry = createSlotRegistry();
      builtin(registry);
      registry.replaceOwner("acme", [
        { slot: UiSlot.ChatComposer, id: "acme/a", order: 0, priority: 5, render: () => <p>composer A</p> },
        { slot: UiSlot.ChatComposer, id: "acme/b", order: 0, priority: -1, render: () => <p>composer B</p> },
      ]);
      const view = mount(registry);
      expect(view.getByText("composer B")).toBeTruthy();
      expect(view.queryByText("composer A")).toBeNull();
    });

    test("a replacement that throws leaves the built-in, with a note naming the plugin", () => {
      const quiet = spyOn(console, "error").mockImplementation(() => {});
      const registry = createSlotRegistry();
      builtin(registry);
      plugin(registry, () => {
        throw new Error("boom");
      });
      const view = mount(registry);
      quiet.mockRestore();
      expect(view.getByText("built-in composer")).toBeTruthy();
      expect(document.querySelector("[data-ui-placeholder=acme]")).not.toBeNull();
    });

    test("a replacement that renders nothing leaves the built-in", async () => {
      const registry = createSlotRegistry();
      builtin(registry);
      plugin(registry, () => null);
      const view = mount(registry);
      await waitFor(() => view.getByText("built-in composer"), WAIT);
    });

    test("removing the plugin brings the built-in back", async () => {
      const registry = createSlotRegistry();
      builtin(registry);
      plugin(registry, () => <p>acme composer</p>);
      const view = mount(registry);
      expect(view.getByText("acme composer")).toBeTruthy();
      act(() => registry.replaceOwner("acme", []));
      await waitFor(() => view.getByText("built-in composer"), WAIT);
    });

    test("in the app a plugin's panel takes the place of the message box, and the box returns when the plugin goes", async () => {
      const { demo, connection } = world();
      demo.setUi([entry("composer", { slot: "chat.composer", order: 1, kind: "panel", title: "Mine", blocks: [{ kind: "markdown", text: "Plugin composer here" }] })]);
      const view = open(`#/sessions/${await chat(connection)}`, connection);
      await view.findByText("Plugin composer here");
      expect(view.queryByLabelText("Message")).toBeNull();
      demo.setUi([]);
      await view.findByLabelText("Message");
    });
  });
}
