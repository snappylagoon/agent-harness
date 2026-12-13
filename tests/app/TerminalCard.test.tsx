import { PanePlacement } from "@agent-harness/protocol/PanePlacement";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load (they read `document` at import).
import { cleanup, fireEvent, render, releaseDom, waitFor, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetChatTabs } from "@agent-harness/app/features/tabs/useChatTabs";
import { resetSessionFeeds } from "@agent-harness/app/features/chat/SessionFeeds";
import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { defaultLayout, openPane, terminalPaneId } from "@agent-harness/app/features/layout/Layout";
import type { LayoutDoc } from "@agent-harness/app/features/layout/Layout";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import { TERMINAL_OPEN_TOOL, TerminalCommand, TerminalWords } from "@agent-harness/app/features/terminal/Constants";
import { openedTerminal } from "@agent-harness/app/features/terminal/OpenedTerminal";
import { showTerminalInDoc } from "@agent-harness/app/features/terminal/OpenTerminal";
import { TerminalCard } from "@agent-harness/app/features/terminal/TerminalCard";
import { setTermFactory } from "@agent-harness/app/features/terminal/Xterm";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";

// The agent's terminal in the app: the result card of `terminal_open` (its parser, the layout decision of "Show terminal", the link on a dock) and the
// header switch that shares a terminal with the agent.

releaseDom();

describe("openedTerminal", () => {
  const ok = JSON.stringify({ id: "t1", title: "dev", cwd: "/w", status: "running", shell: "sh" });
  test.each([
    ["a valid result", TERMINAL_OPEN_TOOL, ok, { id: "t1", title: "dev", cwd: "/w", status: "running", placement: null }],
    ["a result with a placement", TERMINAL_OPEN_TOOL, JSON.stringify({ id: "t1", placement: PanePlacement.Below }), { id: "t1", title: "terminal", cwd: "", status: "running", placement: PanePlacement.Below }],
    ["a result with an unknown placement", TERMINAL_OPEN_TOOL, JSON.stringify({ id: "t1", placement: "left" }), { id: "t1", title: "terminal", cwd: "", status: "running", placement: null }],
    ["a result without an id", TERMINAL_OPEN_TOOL, JSON.stringify({ title: "dev" }), null],
    ["text that is not JSON", TERMINAL_OPEN_TOOL, "started", null],
    ["a JSON array", TERMINAL_OPEN_TOOL, "[1]", null],
    ["no output yet", TERMINAL_OPEN_TOOL, null, null],
    ["another tool", "bash", ok, null],
  ])("%s", (_name, tool, output, expected) => {
    expect(openedTerminal(tool, output)).toEqual(expected);
  });
});

describe("showTerminalInDoc", () => {
  const scope = { kind: LayoutScopeKind.Global, id: "" } as const;
  const fields = { cwd: "/w", title: "dev" };
  const withChat = (): LayoutDoc => openPane(defaultLayout(scope), "chat:a", { kind: "chat", sessionId: "s-a" });

  test("a terminal without a pane gets one beside the focused pane, and is focused", () => {
    const doc = showTerminalInDoc(withChat(), "t1", fields);
    expect(doc.panes[terminalPaneId("t1")]).toMatchObject({ kind: "terminal", terminalId: "t1", cwd: "/w", title: "dev" });
    expect(doc.active).toBe(terminalPaneId("t1"));
  });

  test("a terminal that has a pane only has it focused (no second pane)", () => {
    const opened = showTerminalInDoc(withChat(), "t1", fields);
    const chatFocused = { ...opened, active: "chat:a" };
    const doc = showTerminalInDoc(chatFocused, "t1", fields);
    expect(Object.keys(doc.panes)).toHaveLength(Object.keys(opened.panes).length);
    expect(doc.active).toBe(terminalPaneId("t1"));
  });
});

describe("the dock", () => {
  beforeEach(() => {
    window.location.hash = "";
    window.localStorage.clear();
    resetLayouts();
    setFlag("dockEnabled", true);
    setTermFactory(async () => ({
      write: (_bytes: Uint8Array, done: () => void) => done(),
      reset: () => undefined,
      resize: () => undefined,
      size: () => ({ cols: 100, rows: 30 }),
      repaint: () => undefined,
      mount: () => undefined,
      onData: () => undefined,
      fit: () => ({ cols: 100, rows: 30 }),
      focus: () => undefined,
      text: () => "",
      search: () => false,
      dispose: () => undefined,
    }));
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

  test("the header switch shares the terminal, and the card's link focuses its pane", async () => {
    const demo = createDemoBackend({ validate: true });
    const session = (await demo.client.sessions.create({ title: "Chat" })).session;
    window.location.hash = `#/sessions/${session.id}`;
    const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
    await view.findByRole("textbox", { name: "Message" }, { timeout: 3000 });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const palette = await waitFor(() => view.getByRole("dialog", { name: "Command palette" }));
    await waitFor(() => within(palette).getByText(TerminalCommand.New));
    fireEvent.click(within(palette).getByText(TerminalCommand.New));
    const toggle = await view.findByRole("switch", { name: TerminalWords.Share }, { timeout: 3000 });
    fireEvent.click(toggle);
    await waitFor(() => expect(demo.calls.some((call) => call.method === "terminals.update" && call.params.shared === true)).toBe(true), { timeout: 3000 });

    const id = view.container.querySelector<HTMLElement>("[data-terminal-id]")!.dataset.terminalId!;
    const card = render(
      <ClientProvider value={{ mode: "demo", client: demo.client, label: "Demo" }}>
        <TerminalCard terminal={{ id, title: "demo shell", cwd: "/demo", status: "running", placement: null }} />
      </ClientProvider>,
    );
    fireEvent.click(await card.findByRole("button", { name: `${TerminalWords.Show} demo shell` }));
    await waitFor(() => expect(demo.calls.filter((call) => call.method === "terminals.get" && call.params.id === id).length).toBeGreaterThan(1), { timeout: 3000 });
  });
});
