import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { READ_ONLY_NOTE } from "@agent-harness/app/features/chat/Composer";
import { resetSessionFeeds, sessionFeedCount } from "@agent-harness/app/features/chat/SessionFeeds";
import { Axis, LAYOUT_OWNER, LayoutPreset, LayoutScopeKind, PaneKind, layoutKey } from "@agent-harness/app/features/layout/Constants";
import { clearPluginState } from "@agent-harness/app/lib/PluginState";
import { focusPane, groupsOf, openPane, openSessionPane } from "@agent-harness/app/features/layout/Layout";
import type { DockTree } from "@agent-harness/app/features/layout/Layout";
import { applyPreset } from "@agent-harness/app/features/layout/Presets";
import { getSavedLayouts, resetSavedLayouts } from "@agent-harness/app/features/layout/SavedLayoutsStore";
import { flushLayouts, getLayout, resetLayouts, updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { setBrowserSettings } from "@agent-harness/app/features/browser/BrowserPane";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";

import { installHostObject } from "@agent-harness/app/modules/HostObject";
import { CRASH_LIMIT } from "@agent-harness/app/slots/Crashes";
import { getSession, resetSession, setSafe } from "@agent-harness/app/slots/Session";
import { TerminalCommand } from "@agent-harness/app/features/terminal/Constants";
import { setTermFactory } from "@agent-harness/app/features/terminal/Xterm";
import { configureLoader, resetLoader } from "@agent-harness/app/modules/Loader";
import { setNative } from "@agent-harness/app/native/Native";
import type { Native } from "@agent-harness/app/native/Native";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { PANE_STATE_MAX_CHARS } from "@agent-harness/app/features/layout/Constants";
import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The dock of chat panes (flag `dockEnabled`): panes of one window each hold their own session and stream at the same time; focus decides only the keyboard,
// the address and the read-only composer. Registered by `Ui.test.tsx`; the pure rules are in Layout.test.ts and SessionFeeds.test.ts.

const GLOBAL = { kind: LayoutScopeKind.Global, id: "" } as const;
const pane = (container: HTMLElement, sessionId: string): HTMLElement => container.querySelector<HTMLElement>(`[data-pane-session="${sessionId}"]`)!;
const panes = (container: HTMLElement): HTMLElement[] => [...container.querySelectorAll<HTMLElement>("[data-pane-id]")];

/** The app on the dock with the first session open. */
async function openDock(titles: readonly string[], options: { delayMs?: number } = {}) {
  const demo = createDemoBackend({ validate: true, ...options });
  const sessions = [];
  for (const title of titles) {
    sessions.push((await demo.client.sessions.create({ title })).session);
  }
  window.location.hash = `#/sessions/${sessions[0]!.id}`;
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
  await waitFor(() => expect(panes(view.container)).toHaveLength(1), { timeout: 3000 });
  await view.findByRole("textbox", { name: "Message" }, { timeout: 3000 }); // the first pane is drawn
  return { demo, view, sessions };
}

const palette = async (view: ReturnType<typeof render>, command: string): Promise<void> => {
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  const dialog = await waitFor(() => view.getByRole("dialog", { name: "Command palette" }));
  fireEvent.click(within(dialog).getByText(command));
};

const PANE_FIXTURE = pathToFileURL(join(import.meta.dir, "fixtures", "pane-module.js")).href;
const NOTES = "ui-plugins/hello.notes";
const notesView = {
  id: NOTES,
  owner: "ui-plugins",
  entry: { slot: "app.pane", order: 1, kind: "module", title: "Notes", entry: "module.js", requires: { contract: 7 } },
  module: { plugin: "hello", file: "module.js", hash: "00000000000000a1" },
};

const REPLACE_FIXTURE = pathToFileURL(join(import.meta.dir, "fixtures", "pane-replace-module.js")).href;
/** A plugin pane that replaces the built-in pane of `kind` (contract 8). `name` keeps the ids of two plugins apart. */
const replacer = (kind: string, name = "hello") => ({
  id: `ui-plugins/${name}.pane`,
  owner: "ui-plugins",
  entry: { slot: "app.pane", order: 1, kind: "module", title: "Mine", entry: "module.js", replaces: kind, requires: { contract: 8 } },
  module: { plugin: name, file: "module.js", hash: "00000000000000b1" },
});

const openBeside = (sessionId: string): void => updateLayout(GLOBAL, (doc) => openSessionPane(doc, sessionId, { mode: "beside" }));

export function splitTests(): void {
  beforeEach(() => {
    window.location.hash = "";
    window.localStorage.clear();
    resetLayouts();
    setFlag("dockEnabled", true);
  });
  afterEach(() => {
    cleanup();
    resetFlags();
    window.localStorage.clear(); // a saved layout of a case must not seed the next one
    resetLayouts();
    resetSessionFeeds();
  });

  describe("chat splits", () => {
    test("the split command makes two panes, each with its own composer, and only one is focused", async () => {
      const { view } = await openDock(["One"]);
      await palette(view, "Split right");
      await waitFor(() => expect(panes(view.container)).toHaveLength(2), { timeout: 3000 });
      expect(view.getAllByRole("textbox", { name: "Message" })).toHaveLength(2);
      expect(panes(view.container).filter((one) => one.dataset.focused === "true")).toHaveLength(1);
    });

    test("a pane of another session streams its own tokens while the other pane has focus", async () => {
      const { demo, view, sessions } = await openDock(["Alpha", "Beta"], { delayMs: 20 });
      openBeside(sessions[1]!.id);
      await waitFor(() => expect(panes(view.container)).toHaveLength(2), { timeout: 3000 });
      await demo.client.turns.start({ sessionId: sessions[0]!.id, message: "alpha words here" });
      await demo.client.turns.start({ sessionId: sessions[1]!.id, message: "beta words here" });
      await waitFor(() => expect(pane(view.container, sessions[0]!.id).textContent).toContain("You said: alpha words here"), { timeout: 4000 });
      await waitFor(() => expect(pane(view.container, sessions[1]!.id).textContent).toContain("You said: beta words here"), { timeout: 4000 });
      expect(pane(view.container, sessions[0]!.id).textContent).not.toContain("beta words");
      expect(pane(view.container, sessions[1]!.id).textContent).not.toContain("alpha words");
    });

    test("a second pane of the same session has a read-only composer, the focused one is enabled", async () => {
      const { view } = await openDock(["One"]);
      await palette(view, "Split right");
      await waitFor(() => expect(panes(view.container)).toHaveLength(2), { timeout: 3000 });
      const boxes = view.getAllByRole("textbox", { name: "Message" });
      const readOnly = boxes.filter((box) => box.getAttribute("aria-disabled") === "true");
      expect(readOnly).toHaveLength(1);
      expect(view.getAllByText(READ_ONLY_NOTE, { selector: "[data-slot=composer-read-only]" })).toHaveLength(1);
      const focused = panes(view.container).find((one) => one.dataset.focused === "true")!;
      expect(within(focused).getByRole("textbox", { name: "Message" }).getAttribute("aria-disabled")).toBeNull();
    });

    test("the address follows the focused pane", async () => {
      const { view, sessions } = await openDock(["Alpha", "Beta"]);
      openBeside(sessions[1]!.id);
      await waitFor(() => expect(window.location.hash).toBe(`#/chats/sessions/${sessions[1]!.id}`));
      fireEvent.pointerDown(pane(view.container, sessions[0]!.id));
      await waitFor(() => expect(window.location.hash).toBe(`#/chats/sessions/${sessions[0]!.id}`));
    });

    test("after a split a sidebar row of another session is a link that shows that session and moves the address", async () => {
      const { view, sessions } = await openDock(["Dock one", "Dock two"]);
      await palette(view, "Split right");
      await waitFor(() => expect(panes(view.container)).toHaveLength(2), { timeout: 3000 });
      fireEvent.click(await view.findByRole("link", { name: /Dock two/ }, { timeout: 3000 }));
      await waitFor(() => expect(window.location.hash).toBe(`#/chats/sessions/${sessions[1]!.id}`));
      await waitFor(() => expect(pane(view.container, sessions[1]!.id)).toBeTruthy(), { timeout: 3000 });
    });

    test("closing the pane restores the single layout and its address", async () => {
      const { view, sessions } = await openDock(["Alpha", "Beta"]);
      openBeside(sessions[1]!.id);
      await waitFor(() => expect(panes(view.container)).toHaveLength(2), { timeout: 3000 });
      await palette(view, "Close pane");
      await waitFor(() => expect(panes(view.container)).toHaveLength(1), { timeout: 3000 });
  await view.findByRole("textbox", { name: "Message" }, { timeout: 3000 }); // the first pane is drawn
      await waitFor(() => expect(window.location.hash).toBe(`#/chats/sessions/${sessions[0]!.id}`));
    });

    test("an approval raised in an unfocused pane marks that pane", async () => {
      const { demo, view, sessions } = await openDock(["Alpha", "Beta"]);
      openBeside(sessions[1]!.id);
      await waitFor(() => expect(panes(view.container)).toHaveLength(2), { timeout: 3000 });
      fireEvent.pointerDown(pane(view.container, sessions[0]!.id));
      await demo.client.turns.start({ sessionId: sessions[1]!.id, message: "approve this note" });
      await waitFor(() => expect(pane(view.container, sessions[1]!.id).dataset.attention).toBe("true"), { timeout: 4000 });
      expect(pane(view.container, sessions[0]!.id).dataset.attention).toBe("false");
    });

    test.each([
      ["at the cap of chat panes every pane is drawn", 8, false],
      ["past the cap the oldest hidden pane is suspended and its feed stays open", 9, true],
    ])("%s", async (_name, count, suspended) => {
      const { view, sessions } = await openDock(Array.from({ length: count }, (_, at) => `Chat ${at}`));
      updateLayout(GLOBAL, (doc) => sessions.slice(1).reduce((next, one) => openPane(next, `chat:${one.id}`, { kind: PaneKind.Chat, sessionId: one.id }), doc));
      await waitFor(() => expect(getLayout(GLOBAL).active).toBe(`chat:${sessions.at(-1)!.id}`));
      await waitFor(() => expect(view.queryAllByText(/Paused to save memory/)).toHaveLength(suspended ? 1 : 0), { timeout: 4000 });
      expect(sessionFeedCount(sessions[0]!.id)).toBe(1);
    });

    test("with the flag off the chat shows in the fallback workspace: no dock", async () => {
      setFlag("dockEnabled", false);
      const demo = createDemoBackend({ validate: true });
      const { session } = await demo.client.sessions.create({ title: "One" });
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
      await view.findByRole("textbox", { name: "Message" });
      expect(view.container.querySelector("[data-dock-host]") === null).toBe(true); // the fallback renderer over the same document, not the dock (a null check: a failed toBeNull prints the whole page)
    });
  });

  describe("the + menu of the dock header", () => {
    const openMenu = async (view: ReturnType<typeof render>): Promise<HTMLElement> => {
      fireEvent.click(await view.findByRole("button", { name: "Open a pane" }, { timeout: 3000 }));
      return waitFor(() => within(document.body).getByRole("menu"));
    };
    const menuNames = (menu: HTMLElement): string[] => within(menu).getAllByRole("menuitem").map((item) => item.textContent ?? "");

    test("it offers a split new chat action, a terminal, a browser and Changes", async () => {
      const { view } = await openDock(["One"]);
      expect(menuNames(await openMenu(view))).toEqual(["New chat", "", "Terminal", "Browser", "Changes", "Layout"]);
    });

    test("New chat adds a chat pane tab and focuses it", async () => {
      const { view } = await openDock(["One"]);
      fireEvent.click(within(await openMenu(view)).getByRole("menuitem", { name: "New chat" }));
      await waitFor(() => expect(panes(view.container)).toHaveLength(2), { timeout: 3000 });
      expect(getLayout(GLOBAL).panes[getLayout(GLOBAL).active!]?.kind).toBe(PaneKind.Chat);
    });

    const agentMenus = [
      ["dock", "Choose agent for new chat"],
      ["header", "Choose agent for new session"],
    ] as const;
    const openAgents = async (view: ReturnType<typeof render>, surface: string, label: string) => {
      if (surface === "dock") {
        fireEvent.click(within(await openMenu(view)).getByRole("menuitem", { name: label }));
      } else {
        fireEvent.click(await view.findByRole("button", { name: label }));
      }
      return within(await within(document.body).findByRole("menu", { name: label }));
    };

    test.each(agentMenus)("%s: choosing an agent creates and focuses its session", async (surface, label) => {
      const { demo, view } = await openDock(["One"]);
      const menu = await openAgents(view, surface, label);
      fireEvent.click(await menu.findByRole("menuitem", { name: "code-reviewer" }));
      await waitFor(() => expect(panes(view.container)).toHaveLength(2), { timeout: 3000 });
      await waitFor(async () => {
        const active = getLayout(GLOBAL).panes[getLayout(GLOBAL).active!]!;
        expect((await demo.client.sessions.agent.get({ sessionId: active.sessionId! })).binding?.agentId).toBe("code-reviewer");
      });
    });

    test.each(agentMenus)("%s: opening and dismissing agents leaves sessions unchanged", async (surface, label) => {
      const { demo, view } = await openDock(["One"]);
      const before = (await demo.client.sessions.list({})).items.length;
      const menu = await openAgents(view, surface, label);
      const unavailable = await menu.findByRole("menuitem", { name: "release-notes-writer" });
      expect(unavailable.hasAttribute("data-disabled")).toBe(true);
      expect(unavailable.getAttribute("title")).toContain("Missing on this machine");
      fireEvent.focus(await menu.findByRole("menuitem", { name: "code-reviewer" }));
      const trigger = surface === "dock" ? within(document.body).getByRole("menuitem", { name: label }) : view.getByRole("button", { name: label });
      expect(trigger.closest("[data-split-state]")?.getAttribute("data-split-state")).toBe("open");
      fireEvent.keyDown(within(document.body).getByRole("menu", { name: label }), { key: "Escape" });
      await waitUntilGone(() => within(document.body).queryByRole("menu", { name: label }), { timeout: 3000 });
      expect(document.querySelector("[data-split-state=open]")).toBeNull();
      expect((await demo.client.sessions.list({})).items.length).toBe(before);
    });

    test("Browser opens a browser pane", async () => {
      const { view } = await openDock(["One"]);
      fireEvent.click(within(await openMenu(view)).getByRole("menuitem", { name: "Browser" }));
      await waitFor(() => expect(Object.values(getLayout(GLOBAL).panes).some((ref) => ref.kind === PaneKind.Browser)).toBe(true), { timeout: 3000 });
    });

    test("the trigger is a button in the tab order that announces a menu; the agents are a sub-menu", async () => {
      const { view } = await openDock(["One"]);
      const trigger = await view.findByRole("button", { name: "Open a pane" }, { timeout: 3000 });
      expect(trigger.tagName).toBe("BUTTON");
      expect(trigger.getAttribute("tabindex")).not.toBe("-1");
      expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
      fireEvent.click(trigger);
      expect((await within(document.body).findByRole("menuitem", { name: "Choose agent for new chat" })).getAttribute("aria-haspopup")).toBe("menu");
    });
  });

  describe("layout presets, pane moves and saved layouts", () => {
    /** The doc's tree with each group written as its panes' sessions by letter: r(...) is a row, c(...) a column, + joins the tabs of a group. */
    const shapeNow = (letters: Record<string, string>): string => {
      const doc = getLayout(GLOBAL);
      const write = (tree: DockTree): string => (tree.type === "group" ? tree.tabs.map((id) => letters[doc.panes[id]?.sessionId ?? ""]).join("+") : `${tree.direction === Axis.Row ? "r" : "c"}(${tree.children.map(write).join(",")})`);
      return write(doc.dock);
    };

    /** Four panes in a flat row A B C D, A focused, every pane drawn and each with its own feed. */
    async function fourPanes() {
      const world = await openDock(["A", "B", "C", "D"], { delayMs: 20 });
      world.sessions.slice(1).forEach((one) => openBeside(one.id));
      await waitFor(() => expect(panes(world.view.container)).toHaveLength(4), { timeout: 5000 });
      updateLayout(GLOBAL, (doc) => focusPane(applyPreset(doc, LayoutPreset.EvenHorizontal), `chat:${world.sessions[0]!.id}`));
      const letters = Object.fromEntries(world.sessions.map((one, at) => [one.id, "ABCD"[at]!]));
      await waitFor(() => expect(shapeNow(letters)).toBe("r(A,B,C,D)"), { timeout: 3000 });
      return { ...world, letters, ids: world.sessions.map((one) => one.id) };
    }

    /** What must hold through any layout command: the same four panes (by id and session), each still drawn, their feeds open once, the same focus. */
    const keeps = async (world: Awaited<ReturnType<typeof fourPanes>>, before: { ids: string[]; feeds: number[]; active: string | null }): Promise<void> => {
      await waitFor(() => expect(world.ids.every((id) => pane(world.view.container, id) !== null)).toBe(true), { timeout: 4000 });
      expect(Object.keys(getLayout(GLOBAL).panes).sort()).toEqual(before.ids);
      expect(world.ids.map((id) => sessionFeedCount(id))).toEqual(before.feeds);
      expect(getLayout(GLOBAL).active).toBe(before.active);
      expect(panes(world.view.container).filter((one) => one.dataset.focused === "true").map((one) => one.dataset.paneSession)).toEqual([world.ids[0]!]);
    };
    const snapshot = (world: Awaited<ReturnType<typeof fourPanes>>) => ({ ids: Object.keys(getLayout(GLOBAL).panes).sort(), feeds: world.ids.map((id) => sessionFeedCount(id)), active: getLayout(GLOBAL).active });

    // every surface runs the same table; the doc is the proof (the real geometry is DockPresets.webview2.ts)
    const outcomes: [string, string][] = [
      ["Layout: even vertical", "c(A,B,C,D)"],
      ["Layout: main vertical", "r(A,c(B,C,D))"],
      ["Layout: main horizontal", "c(A,r(B,C,D))"],
      ["Layout: tiled", "c(r(A,B),r(C,D))"],
      ["Layout: next preset", "c(A,B,C,D)"],
      ["Pane: rotate", "r(D,A,B,C)"],
      ["Pane: swap right", "r(B,A,C,D)"],
      ["Pane: flip split", "c(A,B,C,D)"],
      ["Pane: join the pane on its right", "r(B+A,C,D)"],
    ];

    test.each(outcomes)("the palette command %s gives %s, and the panes keep their sessions and focus", async (command, want) => {
      const world = await fourPanes();
      const before = snapshot(world);
      await palette(world.view, command);
      await waitFor(() => expect(shapeNow(world.letters)).toBe(want), { timeout: 3000 });
      await keeps(world, before);
    });

    test("the palette command that would change nothing writes nothing", async () => {
      const world = await fourPanes();
      const before = getLayout(GLOBAL);
      await palette(world.view, "Layout: even horizontal");
      await palette(world.view, "Pane: swap up");
      expect(getLayout(GLOBAL)).toBe(before);
    });

    test("a turn that streams while a preset rearranges the panes finishes in its own pane", async () => {
      const world = await fourPanes();
      await world.demo.client.turns.start({ sessionId: world.ids[1]!, message: "beta words here" });
      await palette(world.view, "Layout: tiled");
      await waitFor(() => expect(shapeNow(world.letters)).toBe("c(r(A,B),r(C,D))"), { timeout: 3000 });
      await waitFor(() => expect(pane(world.view.container, world.ids[1]!).textContent).toContain("You said: beta words here"), { timeout: 5000 });
      expect(pane(world.view.container, world.ids[0]!).textContent).not.toContain("beta words");
    });

    test.each([
      ["Ctrl+Alt+L, next preset", { key: "l" }, "c(A,B,C,D)"],
      ["Ctrl+Alt+O, rotate", { key: "o" }, "r(D,A,B,C)"],
      ["Ctrl+Alt+Shift+ArrowRight, swap right", { key: "ArrowRight", shiftKey: true }, "r(B,A,C,D)"],
    ])("the chord %s gives %s", async (_name, event, want) => {
      const world = await fourPanes();
      const before = snapshot(world);
      fireEvent.keyDown(window, { ctrlKey: true, altKey: true, ...event });
      await waitFor(() => expect(shapeNow(world.letters)).toBe(want), { timeout: 3000 });
      await keeps(world, before);
    });

    test("the chord to grow right and equalise change the sizes of the row", async () => {
      const world = await fourPanes();
      const first = (): number => {
        const { dock } = getLayout(GLOBAL);
        return dock.type === "split" ? dock.sizes[0]! : 0;
      };
      fireEvent.keyDown(window, { key: "L", ctrlKey: true, altKey: true, shiftKey: true });
      await waitFor(() => expect(first()).toBeCloseTo(0.3, 5), { timeout: 3000 });
      fireEvent.keyDown(window, { key: "e", ctrlKey: true, altKey: true });
      await waitFor(() => expect(first()).toBeCloseTo(0.25, 5), { timeout: 3000 });
    });

    const openLayoutMenu = async (view: ReturnType<typeof render>): Promise<HTMLElement> => {
      fireEvent.click((await view.findAllByRole("button", { name: "Open a pane" }, { timeout: 3000 }))[0]!);
      fireEvent.click(await within(document.body).findByRole("menuitem", { name: "Layout" }));
      return within(document.body).findByRole("menu", { name: "Layout" });
    };

    test("the Layout submenu of the + menu lists the presets, equalise, rotate and flip", async () => {
      const world = await fourPanes();
      const menu = await openLayoutMenu(world.view);
      expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["even horizontal", "even vertical", "main vertical", "main horizontal", "tiled", "equalise panes", "rotate", "flip split"]);
    });

    test.each([
      ["tiled", "c(r(A,B),r(C,D))"],
      ["rotate", "r(D,A,B,C)"],
      ["flip split", "c(A,B,C,D)"],
    ])("%s in the Layout submenu gives %s and keeps the panes", async (name, want) => {
      const world = await fourPanes();
      const before = snapshot(world);
      fireEvent.click(within(await openLayoutMenu(world.view)).getByRole("menuitem", { name }));
      await waitFor(() => expect(shapeNow(world.letters)).toBe(want), { timeout: 3000 });
      await keeps(world, before);
    });

    test("with one group the arranging entries are disabled and say why", async () => {
      const { view } = await openDock(["One"]);
      const menu = await openLayoutMenu(view);
      for (const name of ["tiled", "rotate", "flip split"]) {
        const item = within(menu).getByRole("menuitem", { name });
        expect(item.getAttribute("aria-disabled")).toBe("true");
        expect(item.getAttribute("title")).toBe("Open a second pane to arrange");
      }
    });

    describe("saved layouts", () => {
      beforeEach(() => resetSavedLayouts());
      afterEach(() => resetSavedLayouts());

      const saveAs = async (view: ReturnType<typeof render>, name: string): Promise<void> => {
        await palette(view, "Layout: save as ...");
        const dialog = await waitFor(() => view.getByRole("dialog", { name: "Save layout as" }));
        fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: name } });
        fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      };

      test("save as, change the arrangement, apply the name, and the layout comes back with the same panes", async () => {
        const world = await fourPanes();
        const before = snapshot(world);
        await saveAs(world.view, "Review");
        await waitFor(() => expect(getSavedLayouts(GLOBAL).map((one) => one.name)).toEqual(["Review"]), { timeout: 3000 });
        await palette(world.view, "Layout: tiled");
        await waitFor(() => expect(shapeNow(world.letters)).toBe("c(r(A,B),r(C,D))"), { timeout: 3000 });
        await palette(world.view, "Layout: apply Review");
        await waitFor(() => expect(shapeNow(world.letters)).toBe("r(A,B,C,D)"), { timeout: 3000 });
        await keeps(world, before);
      });

      test("applying a layout of fewer groups keeps the extra panes as tabs of the last group", async () => {
        const world = await fourPanes();
        updateLayout(GLOBAL, (doc) => openSessionPane(doc, world.ids[0]!, { mode: "beside" }));
        await palette(world.view, "Layout: even vertical");
        await saveAs(world.view, "Stack");
        await palette(world.view, "Layout: tiled");
        await waitFor(() => expect(getSavedLayouts(GLOBAL)).toHaveLength(1), { timeout: 3000 });
        await palette(world.view, "Layout: apply Stack");
        await waitFor(() => expect(shapeNow(world.letters)).toMatch(/^c\(/), { timeout: 3000 });
        expect(panes(world.view.container).length).toBe(Object.keys(getLayout(GLOBAL).panes).length);
      });

      test("an empty name is refused in the dialog, and delete forgets a name", async () => {
        const world = await fourPanes();
        await saveAs(world.view, "  ");
        expect((await within(document.body).findByText("Give the layout a name"))).toBeTruthy();
        fireEvent.click(within(document.body).getByRole("button", { name: "Cancel" }));
        expect(getSavedLayouts(GLOBAL)).toEqual([]);
        await saveAs(world.view, "Review");
        await waitFor(() => expect(getSavedLayouts(GLOBAL)).toHaveLength(1), { timeout: 3000 });
        await palette(world.view, "Layout: delete Review");
        await waitFor(() => expect(getSavedLayouts(GLOBAL)).toEqual([]), { timeout: 3000 });
      });
    });
  });

  describe("a restart", () => {
    const connectionOf = (demo: ReturnType<typeof createDemoBackend>) => ({ mode: "demo" as const, client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() });

    test("a project chat opens in its own project layout, not in the global one", async () => {
      clearPluginState(LAYOUT_OWNER, layoutKey(LayoutScopeKind.Global, "")); // the seam keeps a copy in memory that localStorage.clear() does not reach
      const demo = createDemoBackend({ validate: true });
      const project = await demo.client.projects.create({ name: "Shop" });
      const one = (await demo.client.sessions.create({ title: "Alpha", project: project.id })).session;
      const two = (await demo.client.sessions.create({ title: "Beta", project: project.id })).session;
      const scope = { kind: LayoutScopeKind.Project, id: project.id } as const;
      updateLayout(scope, (doc) => openSessionPane(openSessionPane(doc, one.id, { mode: "focus-or-replace" }), two.id, { mode: "beside" }));
      flushLayouts();
      resetLayouts(); // the window is new: the saved layouts stay, the memory goes
      window.location.hash = `#/sessions/${one.id}`;
      const view = render(<App connection={connectionOf(demo)} />);
      // the project also gets its Tasks pane and its orchestrator chat when it is first opened, so the two saved chats are checked by id
      await waitFor(() => expect(panes(view.container).map((pane) => pane.getAttribute("data-pane-id"))).toEqual(expect.arrayContaining([`chat:${one.id}`, `chat:${two.id}`])), { timeout: 5000 });
      expect(view.container.querySelector("[data-dock-scope]")?.getAttribute("data-dock-scope")).toBe(LayoutScopeKind.Project);
      expect(Object.keys(getLayout(GLOBAL).panes)).toEqual([]);
    });
  });

  describe("plugin pane", () => {
    beforeAll(() => void installHostObject());
    afterEach(resetLoader);

    /** The dock with the plugin "Notes" offering one pane, opened from the palette. */
    async function openNotes() {
      configureLoader({ desktop: () => true, importer: () => import(PANE_FIXTURE) });
      const world = await openDock(["One"]);
      world.demo.setUi([notesView]);
      fireEvent.keyDown(window, { key: "k", ctrlKey: true });
      const dialog = await waitFor(() => world.view.getByRole("dialog", { name: "Command palette" }));
      const item = await waitFor(() => {
        window.dispatchEvent(new Event("focus")); // the app refetches the set when the window gets focus
        return within(dialog).getByText("Open plugin pane: Notes");
      }, { timeout: 4000 });
      fireEvent.click(item);
      const body = await waitFor(
        () => {
          const found = world.view.container.querySelector<HTMLElement>("[data-pane-fixture]");
          expect(found).not.toBeNull();
          return found!;
        },
        { timeout: 3000 },
      );
      return { ...world, body };
    }
    const stateText = (view: ReturnType<typeof render>): string => view.container.querySelector("[data-pane-state]")!.textContent!;

    test("a module pane draws in the dock and its state survives closing and reopening the pane", async () => {
      const { view, body } = await openNotes();
      expect(body.getAttribute("data-pane-fixture")).toBe(`plugin:${NOTES}`);
      fireEvent.click(within(body).getByText("save"));
      expect(stateText(view)).toBe('{"saved":true}');
      fireEvent.click(within(body).getByText("close"));
      await waitFor(() => expect(view.container.querySelector("[data-pane-fixture]")).toBeNull());
      fireEvent.keyDown(window, { key: "k", ctrlKey: true });
      fireEvent.click(within(await view.findByRole("dialog", { name: "Command palette" })).getByText("Open plugin pane: Notes"));
      await waitFor(() => expect(view.container.querySelector("[data-pane-fixture]")).not.toBeNull(), { timeout: 3000 });
      expect(stateText(view)).toBe('{"saved":true}');
    });

    test("a state over the cap is refused with a warning and the old value stays", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      const { view, body } = await openNotes();
      fireEvent.click(within(body).getByText("save"));
      fireEvent.click(within(body).getByText("save big"));
      expect(stateText(view)).toBe('{"saved":true}');
      expect(warn.mock.calls.some((call) => String(call[0]).includes(`limit is ${PANE_STATE_MAX_CHARS}`))).toBe(true);
      warn.mockRestore();
    });

    test("when the plugin is removed its pane shows the placeholder and the layout keeps it", async () => {
      const { demo, view } = await openNotes();
      demo.setUi([]);
      window.dispatchEvent(new Event("focus"));
      const missing = await waitFor(
        () => {
          const found = view.container.querySelector<HTMLElement>("[data-plugin-pane-missing]");
          expect(found).not.toBeNull();
          return found!;
        },
        { timeout: 4000 },
      );
      expect(missing.textContent).toContain(`The plugin pane ${NOTES} is not available`);
      expect(Object.values(getLayout(GLOBAL).panes).some((ref) => ref.pluginEntry === NOTES)).toBe(true);
      fireEvent.click(within(missing).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(Object.values(getLayout(GLOBAL).panes).some((ref) => ref.kind === PaneKind.Plugin)).toBe(false));
    });
  });

  describe("a plugin pane that replaces a built-in pane", () => {
    beforeAll(() => void installHostObject());
    let restoreSettings = (): void => undefined;
    beforeEach(() => {
      restoreSettings = setBrowserSettings({ blockedAfterMs: 60_000, probe: async () => false });
    });
    afterEach(() => {
      restoreSettings();
      resetLoader();
      resetSession();
      (globalThis as { __REPLACE_CRASH__?: boolean }).__REPLACE_CRASH__ = false;
    });

    /** The dock with a browser pane at 3000, then the plugin that replaces the browser pane is served. */
    async function replacedBrowser(setup: "live" | "restored" = "live") {
      configureLoader({ desktop: () => true, importer: () => import(REPLACE_FIXTURE) });
      const world = await openDock(["One"]);
      await palette(world.view, "Open browser pane");
      const section = await waitFor(() => world.view.container.querySelector<HTMLElement>("[data-browser-pane]")!, { timeout: 3000 });
      const address = within(section).getByLabelText("Address") as HTMLInputElement;
      fireEvent.change(address, { target: { value: "3000" } });
      fireEvent.submit(address.closest("form")!);
      await waitFor(() => expect(Object.values(getLayout(GLOBAL).panes).find((ref) => ref.kind === PaneKind.Browser)?.url).toBe("http://localhost:3000/"));
      if (setup === "restored") {
        // a restart: the window is gone, the saved layout stays, and the plugin is served from the first fetch
        world.view.unmount();
        flushLayouts();
        resetLayouts();
        world.demo.setUi([replacer("browser")]);
        const view = render(<App connection={{ mode: "demo", client: world.demo.client, label: "Demo data (in memory)", dispose: () => world.demo.client.close() }} />);
        return { ...world, view };
      }
      world.demo.setUi([replacer("browser")]);
      window.dispatchEvent(new Event("focus"));
      return world;
    }
    type View = ReturnType<typeof render>;
    const replaced = (view: View) => view.container.querySelector<HTMLElement>("[data-replace-fixture]");
    const builtin = (view: View) => view.container.querySelector<HTMLInputElement>("[data-browser-pane] input");
    /** Wait until the plugin's body (or the built-in's address box) is on screen, and return it. */
    const pluginBody = (view: View) => waitFor(() => { const found = replaced(view); expect(found).not.toBeNull(); return found!; }, { timeout: 5000 });
    const ADDRESS = "http://localhost:3000/";
    /** Wait until the built-in browser pane is on screen showing the pane's address. */
    const builtinShows = (view: View) => waitFor(() => expect(builtin(view)?.value).toBe(ADDRESS), { timeout: 3000 });

    test.each([["live"], ["restored"]] as const)("a browser pane (%s) shows the plugin with the pane's address, in the same pane", async (setup) => {
      const { view } = await replacedBrowser(setup);
      const body = await pluginBody(view);
      expect(body.textContent).toContain("Replaced browser | session= | url=http://localhost:3000/");
      expect(builtin(view) === null).toBe(true);
      expect(body.closest("[data-pane-id]")?.getAttribute("data-pane-id")).toBe(body.textContent!.split("id=")[1]);
    });

    test.each([
      ["the plugin is turned off", async (world: Awaited<ReturnType<typeof replacedBrowser>>) => { world.demo.setUi([]); window.dispatchEvent(new Event("focus")); }],
      ["safe mode starts", async () => setSafe(true)],
    ] as const)("the built-in pane is back with the same address when %s", async (_name, act) => {
      const world = await replacedBrowser();
      await pluginBody(world.view);
      await act(world);
      await waitFor(() => expect(replaced(world.view) === null).toBe(true), { timeout: 5000 }); // a failed expect on an element would format the whole DOM
      await builtinShows(world.view);
      expect(Object.values(getLayout(GLOBAL).panes).find((ref) => ref.kind === PaneKind.Browser)?.url).toBe(ADDRESS);
    }, 30_000);

    test("a plugin pane that throws is replaced by the built-in, and the crash is counted", async () => {
      const error = spyOn(console, "error").mockImplementation(() => {});
      (globalThis as { __REPLACE_CRASH__?: boolean }).__REPLACE_CRASH__ = true;
      const { view } = await replacedBrowser();
      await waitFor(() => expect(view.container.querySelector("[data-ui-placeholder]")).not.toBeNull(), { timeout: 5000 });
      await builtinShows(view);
      expect(replaced(view) === null).toBe(true);
      expect(getSession().crashes["ui-plugins/hello"]).toBeGreaterThan(0);
      error.mockRestore();
    });

    test("a chat pane replaced by a plugin gets its session and its feed stays open", async () => {
      configureLoader({ desktop: () => true, importer: () => import(REPLACE_FIXTURE) });
      const { demo, view, sessions } = await openDock(["One"]);
      demo.setUi([replacer("chat")]);
      window.dispatchEvent(new Event("focus"));
      const body = await pluginBody(view);
      expect(body.textContent).toContain(`session=${sessions[0]!.id} `);
      expect(view.queryByRole("textbox", { name: "Message" }) === null).toBe(true);
      expect(sessionFeedCount(sessions[0]!.id)).toBeGreaterThan(0);
    });

    /** A restart on the same data: the window is gone, the saved layout stays, the plugin is served from the first fetch. */
    function restart(world: Awaited<ReturnType<typeof replacedBrowser>>) {
      world.view.unmount();
      flushLayouts();
      resetLayouts();
      const view = render(<App connection={{ mode: "demo", client: world.demo.client, label: "Demo data (in memory)", dispose: () => world.demo.client.close() }} />);
      return { ...world, view };
    }

    test.each([[1], [2], [3]])("a replacing pane that throws %i time(s) shows the built-in each time, counts each crash and keeps the address; the third turns the plugin off", async (times) => {
      const error = spyOn(console, "error").mockImplementation(() => {});
      (globalThis as { __REPLACE_CRASH__?: boolean }).__REPLACE_CRASH__ = true;
      let world = await replacedBrowser();
      for (let crash = 1; crash <= times; crash += 1) {
        world = crash === 1 ? world : restart(world);
        await waitFor(() => expect(world.view.container.querySelector("[data-ui-placeholder]")).not.toBeNull(), { timeout: 5000 });
        await builtinShows(world.view);
        expect(replaced(world.view) === null).toBe(true);
        expect(getSession().crashes["ui-plugins/hello"]).toBe(crash);
        expect(getSession().turnedOff.includes("hello")).toBe(crash >= CRASH_LIMIT);
        expect(Object.values(getLayout(GLOBAL).panes).find((ref) => ref.kind === PaneKind.Browser)?.url).toBe(ADDRESS);
      }
      error.mockRestore();
    }, 30_000);

    // Each kind: the plugin draws it with that pane's context, and off or safe mode gives the built-in back with the same state.
    const KINDS = {
      chat: {
        open: async () => undefined,
        state: (sessionId: string) => ({ text: `session=${sessionId} `, terminal: "" }),
        builtin: (view: View) => view.queryByRole("textbox", { name: "Message" }) !== null,
      },
      terminal: {
        open: async (world: { view: View }) => {
          await palette(world.view, TerminalCommand.New);
          await waitFor(() => expect(world.view.container.querySelector("[data-terminal-id]")).not.toBeNull(), { timeout: 3000 });
        },
        state: () => ({ text: "session= ", terminal: "" }),
        builtin: (view: View) => view.container.querySelector("[data-terminal-id]") !== null,
      },
    } as const;
    test.each(Object.keys(KINDS).flatMap((kind) => [[kind, "the plugin is turned off"], [kind, "safe mode starts"]]) as [keyof typeof KINDS, string][])(
      "a replaced %s pane gets its own context, and the built-in is back with the same state when %s",
      async (kind, when) => {
        setTermFactory(async () => ({ write: (_bytes: Uint8Array, done: () => void) => done(), reset: () => undefined, resize: () => undefined, size: () => ({ cols: 80, rows: 24 }), repaint: () => undefined, mount: () => undefined, onData: () => undefined, fit: () => ({ cols: 80, rows: 24 }), focus: () => undefined, text: () => "", search: () => false, dispose: () => undefined }));
        configureLoader({ desktop: () => true, importer: () => import(REPLACE_FIXTURE) });
        const world = await openDock(["One"]);
        await KINDS[kind].open(world);
        const before = Object.entries(getLayout(GLOBAL).panes).find(([, ref]) => ref.kind === kind)!;
        world.demo.setUi([replacer(kind)]);
        window.dispatchEvent(new Event("focus"));
        const body = await pluginBody(world.view);
        const sessionId = world.sessions[0]!.id;
        expect(body.dataset.replaceFixture).toBe(kind);
        expect(body.closest("[data-pane-id]")?.getAttribute("data-pane-id")).toBe(before[0]);
        expect(body.textContent).toContain(KINDS[kind].state(sessionId).text.replace("session= ", kind === "terminal" ? "session= " : `session=${sessionId} `));
        if (kind === "terminal") {
          expect(body.dataset.replaceTerminal).toBe(before[1].terminalId!);
        }
        if (kind === "chat") {
          expect(sessionFeedCount(sessionId)).toBeGreaterThan(0); // the live feed stays open while the plugin draws
        }
        if (when === "safe mode starts") {
          setSafe(true);
        } else {
          world.demo.setUi([]);
          window.dispatchEvent(new Event("focus"));
        }
        await waitFor(() => expect(replaced(world.view) === null).toBe(true), { timeout: 5000 });
        await waitFor(() => expect(KINDS[kind].builtin(world.view)).toBe(true), { timeout: 5000 });
        expect(getLayout(GLOBAL).panes[before[0]]).toEqual(before[1]); // kind, session and terminal id are the layout's: untouched
        setTermFactory();
      },
      30_000,
    );

    test("each pane's plugin gets the items of that pane's session, not of the focused chat", async () => {
      configureLoader({ desktop: () => true, importer: () => import(REPLACE_FIXTURE) });
      const { demo, view, sessions } = await openDock(["Alpha", "Beta"], { delayMs: 20 });
      openBeside(sessions[1]!.id);
      await waitFor(() => expect(panes(view.container)).toHaveLength(2), { timeout: 3000 });
      demo.setUi([replacer("chat")]);
      window.dispatchEvent(new Event("focus"));
      await demo.client.turns.start({ sessionId: sessions[0]!.id, message: "alpha words" });
      await demo.client.turns.start({ sessionId: sessions[1]!.id, message: "beta words" });
      const items = (id: string) => pane(view.container, id).querySelector<HTMLElement>("[data-replace-fixture]")?.dataset.replaceItems ?? "";
      await waitFor(() => expect(items(sessions[0]!.id)).toContain("assistant:You said: alpha words"), { timeout: 5000 });
      await waitFor(() => expect(items(sessions[1]!.id)).toContain("assistant:You said: beta words"), { timeout: 5000 });
      expect(items(sessions[0]!.id)).not.toContain("beta");
      expect(items(sessions[1]!.id)).not.toContain("alpha");
    }, 30_000);

    test("api.pane.setUrl on a replaced browser pane goes through the loopback rule and is saved in the layout", async () => {
      const world = await replacedBrowser();
      const body = await pluginBody(world.view);
      const set = (url: string) => {
        (globalThis as { __REPLACE_URL__?: string }).__REPLACE_URL__ = url;
        fireEvent.click(body.querySelector("[data-replace-seturl]")!);
      };
      const savedUrl = () => Object.values(getLayout(GLOBAL).panes).find((ref) => ref.kind === PaneKind.Browser)?.url;
      set("https://example.com");
      await waitFor(() => expect([...world.view.container.querySelectorAll("[role=alert]")].map((one) => one.textContent).join("|")).toContain("Only http://127.0.0.1 and http://localhost addresses open here"));
      expect(savedUrl()).toBe(ADDRESS);
      set("3001");
      await waitFor(() => expect(savedUrl()).toBe("http://localhost:3001/"));
      expect(world.view.container.querySelector("[data-pane-id] > p[role=alert]") === null).toBe(true);
      expect((await pluginBody(world.view)).textContent).toContain("url=http://localhost:3001/");
    });

    test("two plugins that replace one kind: the first is drawn and Extensions names the other as ignored", async () => {
      configureLoader({ desktop: () => true, importer: () => import(REPLACE_FIXTURE) });
      const { demo, view } = await openDock(["One"]);
      await palette(view, "Open browser pane");
      await waitFor(() => view.container.querySelector("[data-browser-pane]")!, { timeout: 3000 });
      demo.setUi([replacer("browser", "zeta"), replacer("browser", "alpha")]);
      window.dispatchEvent(new Event("focus"));
      await pluginBody(view);
      window.location.hash = "#/settings?tab=extensions";
      const note = await waitFor(() => { const found = view.container.querySelector<HTMLElement>("[data-pane-replace-ignored]"); expect(found).not.toBeNull(); return found!; }, { timeout: 5000 });
      expect(note.getAttribute("data-pane-replace-ignored")).toBe("ui-plugins/zeta.pane");
      expect(note.textContent).toContain("ui-plugins/alpha.pane is used instead");
    });
  });

  describe("browser pane", () => {
    test("the palette opens it; only local addresses load; Open externally goes through native; a frame that never loads gets the notice", async () => {
      const opened: string[] = [];
      const restoreNative = setNative({ openExternal: async (url: string) => void opened.push(url) } as unknown as Native);
      const restoreSettings = setBrowserSettings({ blockedAfterMs: 150, probe: async (port) => port === 5173 });
      try {
        const { view } = await openDock(["One"]);
        await palette(view, "Open browser pane");
        const section = await waitFor(() => view.container.querySelector<HTMLElement>("[data-browser-pane]")!, { timeout: 3000 });
        expect(section.closest("[data-pane-id]")?.getAttribute("data-pane-session")).toBeNull();
        expect(await within(section).findByRole("button", { name: "http://localhost:5173" })).toBeTruthy();
        const address = within(section).getByLabelText("Address") as HTMLInputElement;

        fireEvent.change(address, { target: { value: "https://example.com" } });
        fireEvent.submit(address.closest("form")!);
        expect(within(section).getByRole("alert").textContent).toContain("Only http://127.0.0.1 and http://localhost addresses open here");
        expect(section.querySelector("iframe")).toBeNull();
        fireEvent.click(within(within(section).getByRole("alert")).getByRole("button", { name: "Open externally" }));
        expect(opened).toEqual(["https://example.com/"]);

        fireEvent.change(address, { target: { value: "3000" } });
        fireEvent.submit(address.closest("form")!);
        const frame = section.querySelector("iframe")!;
        expect(frame.getAttribute("src")).toBe("http://localhost:3000/");
        expect(frame.getAttribute("title")).toBe("Browser page");
        expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-same-origin allow-popups");
        expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
        expect(section.querySelector("[data-browser-blocked]")).toBeNull();
        await waitFor(() => expect(section.querySelector("[data-browser-blocked]")?.textContent).toContain("This page does not allow embedding, or did not load"), { timeout: 2000 });
        expect(Object.values(getLayout(GLOBAL).panes).find((ref) => ref.kind === PaneKind.Browser)?.url).toBe("http://localhost:3000/");
      } finally {
        restoreSettings();
        restoreNative();
      }
    });

    test.each([
      ["refuse framing", [["x-frame-options", "DENY"]], true],
      ["allow framing", [["content-type", "text/html"]], false],
      ["cannot be read", null, false],
    ] as const)("a frame that fires load shows the blocked notice only when the headers %s", async (_name, headers, notice) => {
      const restoreNative = setNative({ frameHeaders: async () => (headers === null ? Promise.reject(new Error("no shell")) : headers) } as unknown as Native);
      const restoreSettings = setBrowserSettings({ blockedAfterMs: 60_000, probe: async () => false });
      try {
        const { view } = await openDock(["One"]);
        await palette(view, "Open browser pane");
        const section = await waitFor(() => view.container.querySelector<HTMLElement>("[data-browser-pane]")!, { timeout: 3000 });
        const address = within(section).getByLabelText("Address") as HTMLInputElement;
        fireEvent.change(address, { target: { value: "3000" } });
        fireEvent.submit(address.closest("form")!);
        const frame = section.querySelector("iframe")!;
        await new Promise((resolve) => setTimeout(resolve, 100));
        fireEvent.load(frame);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(section.querySelector("[data-browser-blocked]") !== null).toBe(notice);
      } finally {
        restoreSettings();
        restoreNative();
      }
    });
  });
}
