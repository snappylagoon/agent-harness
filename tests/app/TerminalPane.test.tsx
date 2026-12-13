import { afterEach, beforeEach, describe, expect, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load (they read `document` at import).
import { cleanup, fireEvent, render, releaseDom, waitFor, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetChatTabs } from "@agent-harness/app/features/tabs/useChatTabs";
import { resetSessionFeeds } from "@agent-harness/app/features/chat/SessionFeeds";
import { LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { openPane } from "@agent-harness/app/features/layout/Layout";
import { resetLayouts, updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { paneKindsAvailable } from "@agent-harness/app/features/layout/PaneHost";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import { decodeBase64 } from "@agent-harness/app/features/terminal/Base64";
import { TerminalCommand } from "@agent-harness/app/features/terminal/Constants";
import { setTermFactory } from "@agent-harness/app/features/terminal/Xterm";
import type { TermHandle } from "@agent-harness/app/features/terminal/Xterm";

// The terminal pane on the dock (flag `dockEnabled`), over the demo host's scripted shell and a stand-in for xterm (happy-dom has no canvas). The stream, the
// keys and the pure rules have their own files (TerminalStream.test.ts, TerminalKeys.test.ts); this one is the pane: attach, close, the banner, the capability.

releaseDom();

const GLOBAL = { kind: LayoutScopeKind.Global, id: "" } as const;

/** A screen that records what is written to it and lets a test type. */
function fakeScreen() {
  const handles: (TermHandle & { screen: string; grid: { cols: number; rows: number }; type(text: string): void })[] = [];
  let typed: (data: string) => void = () => undefined;
  setTermFactory(async () => {
    const handle = {
      screen: "",
      write: (bytes: Uint8Array, done: () => void) => {
        handle.screen += new TextDecoder().decode(bytes);
        done();
      },
      reset: () => void (handle.screen = ""),
      resize: (cols: number, rows: number) => void (handle.grid = { cols, rows }),
      grid: { cols: 100, rows: 30 },
      size: () => handle.grid,
      repaint: () => undefined,
      mount: () => undefined,
      onData: (listener: (data: string) => void) => void (typed = listener),
      fit: () => ({ cols: 100, rows: 30 }),
      focus: () => undefined,
      text: () => handle.screen,
      search: () => false,
      dispose: () => undefined,
      type: (text: string) => typed(text),
    };
    handles.push(handle);
    return handle;
  });
  return handles;
}

async function openDock(options: { terminals?: boolean } = {}) {
  const demo = createDemoBackend({ validate: true, ...options });
  const session = (await demo.client.sessions.create({ title: "Chat" })).session;
  window.location.hash = `#/sessions/${session.id}`;
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
  await view.findByRole("textbox", { name: "Message" }, { timeout: 3000 });
  return { demo, view, session };
}

const palette = async (view: ReturnType<typeof render>) => {
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  return waitFor(() => view.getByRole("dialog", { name: "Command palette" }));
};
const run = async (view: ReturnType<typeof render>, command: string): Promise<void> => {
  const dialog = await palette(view);
  await waitFor(() => within(dialog).getByText(command));
  fireEvent.click(within(dialog).getByText(command));
};
/** Wait for an element: `waitFor` with a bare query would return null at once. */
const banner = (view: ReturnType<typeof render>): Promise<HTMLElement> =>
  waitFor(
    () => {
      const found = view.container.querySelector<HTMLElement>("[data-slot=terminal-ended]");
      if (found === null) {
        throw new Error("no banner yet");
      }
      return found;
    },
    { timeout: 3000 },
  );
const terminalPane = (view: ReturnType<typeof render>): HTMLElement | null => view.container.querySelector<HTMLElement>("[data-terminal-id]");

beforeEach(() => {
  window.location.hash = "";
  window.localStorage.clear();
  resetLayouts();
  setFlag("dockEnabled", true);
});
afterEach(() => {
  cleanup();
  setTermFactory();
  resetFlags();
  window.localStorage.clear();
  resetLayouts();
  resetChatTabs();
  resetSessionFeeds();
});

describe("terminal pane", () => {
  test("New terminal here attaches with the chat's session id, shows the shell's output, and closing the pane calls terminals.close", async () => {
    const screens = fakeScreen();
    const { demo, view, session } = await openDock();
    await run(view, TerminalCommand.NewHere);
    await waitFor(() => expect(terminalPane(view)).not.toBeNull(), { timeout: 3000 });
    const create = demo.calls.find((call) => call.method === "terminals.create")!;
    expect(create.params.session_id).toBe(session.id);
    const id = terminalPane(view)!.dataset.terminalId!;
    await waitFor(() => expect(screens[0]?.screen).toContain("Demo shell"), { timeout: 3000 });
    await run(view, "Close pane");
    await waitFor(() => expect(demo.calls.some((call) => call.method === "terminals.close" && call.params.id === id)).toBe(true), { timeout: 3000 });
  });

  test("typing reaches the shell and its answer reaches the screen", async () => {
    const screens = fakeScreen();
    const { view } = await openDock();
    await run(view, TerminalCommand.New);
    await waitFor(() => expect(screens[0]?.screen).toContain("$ "), { timeout: 3000 });
    screens[0]!.type("echo marker42\r");
    await waitFor(() => expect(screens[0]!.screen).toContain("marker42\r\n$ "), { timeout: 3000 });
  });

  test("when the shell exits the banner shows, the screen stays, and Respawn opens a new shell in the same folder in the same pane", async () => {
    const screens = fakeScreen();
    const { demo, view } = await openDock();
    await run(view, TerminalCommand.New);
    await waitFor(() => expect(screens[0]?.screen).toContain("$ "), { timeout: 3000 });
    const first = terminalPane(view)!.dataset.terminalId!;
    screens[0]!.type("exit\r");
    const ended = await banner(view);
    expect(ended.textContent).toContain("Process ended");
    expect(screens[0]!.screen).toContain("Demo shell");
    fireEvent.click(within(ended).getByRole("button", { name: "Respawn" }));
    await waitFor(() => expect(terminalPane(view)?.dataset.terminalId).not.toBe(first), { timeout: 3000 });
    const creates = demo.calls.filter((call) => call.method === "terminals.create");
    expect(creates).toHaveLength(2);
    expect(creates[1]!.params.cwd).toBe("/demo");
    await waitFor(() => expect(view.container.querySelector("[data-slot=terminal-ended]")).toBeNull(), { timeout: 3000 });
  });

  test("a restored pane whose terminal the host no longer knows shows the banner", async () => {
    fakeScreen();
    const { view } = await openDock();
    await palette(view); // the host's capabilities are read once the dock is on screen
    fireEvent.keyDown(window, { key: "Escape" });
    updateLayout(GLOBAL, (doc) => openPane(doc, "terminal:term_gone", { kind: PaneKind.Terminal, terminalId: "term_gone", cwd: "/demo", title: "Terminal" }));
    expect((await banner(view)).textContent).toContain("gone");
  });

  test("the terminal kind is hidden unless the host advertises terminals", async () => {
    fakeScreen();
    expect(paneKindsAvailable()).toEqual([PaneKind.Chat, PaneKind.Tasks, PaneKind.Browser, PaneKind.Changes]);
    expect(paneKindsAvailable({ terminals: true })).toContain(PaneKind.Terminal);
    const { view } = await openDock({ terminals: false });
    const dialog = await palette(view);
    await waitFor(() => within(dialog).getByText("Split right"));
    expect(within(dialog).queryByText(TerminalCommand.New)).toBeNull();
    expect(within(dialog).queryByText(TerminalCommand.NewHere)).toBeNull();
  });

  test("with terminals advertised the palette offers both commands", async () => {
    fakeScreen();
    const { view } = await openDock();
    const dialog = await palette(view);
    await waitFor(() => within(dialog).getByText(TerminalCommand.New));
    expect(within(dialog).getByText(TerminalCommand.NewHere)).toBeTruthy();
    expect(decodeBase64("aGk=")).toEqual(new TextEncoder().encode("hi"));
  });
});
