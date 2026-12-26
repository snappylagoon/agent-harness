import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor, waitUntilGone } from "./Dom";
import { act } from "react";
import { App } from "@agent-harness/app/App";
import { DEMO_UI } from "@agent-harness/app/demo/Ui";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { resetLayouts, getLayout, updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { DelegateState } from "@agent-harness/client-sdk";
import { Axis, LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { projectTasksPaneId } from "@agent-harness/app/features/layout/ProjectTasksIdentity";
import { closePane, openPane, splitActive } from "@agent-harness/app/features/layout/Layout";
import { DEFAULT_COLS, DEFAULT_ROWS } from "@agent-harness/app/features/terminal/Constants";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import { navigate } from "@agent-harness/app/router/Router";
import { panePath, sessionPath, workspacePath, GLOBAL_WORKSPACE } from "@agent-harness/app/features/navigation/Routes";

beforeEach(() => { window.history.replaceState(null, "", "#/chats"); resetPluginState(); resetLayouts(); });
afterEach(() => { cleanup(); resetLayouts(); resetFlags(); });
async function world(dock: boolean) {
  setFlag("dockEnabled", dock);
  const demo = createDemoBackend({ validate: true });
  demo.setUi([...DEMO_UI, {
    id: "task-board/tasks", owner: "task-board",
    entry: { slot: "app.pane", order: 0, kind: "module", title: "Tasks", entry: "task-board.js", replaces: "tasks", requires: { contract: 8 } },
    module: { plugin: "task-board", file: "task-board.js", hash: "00000000000000a1" },
  }]);
  const p = await demo.client.projects.create({ name: "Project One" });
  const q = await demo.client.projects.create({ name: "Project Two" });
  const a = (await demo.client.sessions.create({ title: "First project session", project: p.id, agent: "orchestrator" })).session;
  const b = (await demo.client.sessions.create({ title: "Second project session", project: p.id })).session;
  const loose = (await demo.client.sessions.create({ title: "Loose session" })).session;
  const scope = { kind: LayoutScopeKind.Project, id: p.id };
  window.history.replaceState(null, "", `#${sessionPath(scope, a.id)}`);
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Isolated navigation fixture", dispose: () => demo.client.close() }} />);
  await view.findByRole("textbox", { name: "Message" }, { timeout: 10_000 });
  return { demo, view, p, q, a, b, loose, scope, sessionScope: { ...scope, sessionId: a.id } };
}
const focused = (root: HTMLElement, sessionId: string): boolean => root.querySelector(`[data-pane-session="${sessionId}"][data-focused="true"]`) !== null;
const focusedChat = (root: HTMLElement, sessionId: string): boolean => root.querySelector(`[data-pane-id="chat:${sessionId}"][data-focused="true"]`) !== null;
async function clickSession(view: ReturnType<typeof render>, id: string) {
  const link = await waitFor(() => {
    const found = [...view.container.querySelectorAll<HTMLAnchorElement>("[data-slot=sidebar-chats] a")].find((anchor) => {
      const href = anchor.getAttribute("href") ?? "";
      return href === `#/sessions/${id}` || (href.includes(`/sessions/${id}`) && !href.includes("beside_session="));
    });
    if (!found) throw new Error("Waiting for sidebar session");
    return found;
  });
  await act(async () => { fireEvent.click(link); await new Promise((resolve) => setTimeout(resolve, 0)); });
}

describe("real route-owned sidebar activation", () => {
  test.each([true, false])("dock=%s: middle click closes a tab and Ctrl+Shift+T reopens it", async (dock) => {
    const { view, sessionScope: scope, b } = await world(dock);
    await act(async () => updateLayout(scope, (doc) => openPane(doc, "recent", { kind: PaneKind.Chat, sessionId: b.id, title: b.title! })));
    const tab = await view.findByRole("tab", { name: b.title! });
    await act(async () => {
      const target = dock ? tab.querySelector(".dv-default-tab-content")! : tab;
      fireEvent.mouseDown(target, { button: 1 });
      fireEvent(target, new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
    });
    await waitUntilGone(() => view.queryByRole("tab", { name: b.title! }));
    await act(async () => { fireEvent.keyDown(window, { key: "T", ctrlKey: true, shiftKey: true }); });
    await view.findByRole("tab", { name: b.title! });
    expect(getLayout(scope).active).toBe("recent");
  });

  test.each([true, false])("dock=%s: split groups share exactly one main-header sidebar control", async (dock) => {
    const { view, sessionScope: scope, a } = await world(dock);
    await act(async () => updateLayout(scope, (doc) => splitActive(doc, Axis.Row, "split-chat", { kind: PaneKind.Chat, sessionId: a.id, title: "Second view" })));
    await waitFor(() => expect(view.container.querySelectorAll("[data-main-sidebar-toggle]")).toHaveLength(1));
    expect(view.container.querySelector("[data-workspace-main-control] [data-main-sidebar-toggle]")).toBeTruthy();
    if (dock) expect(view.container.querySelectorAll("[data-workspace-main-space]")).toHaveLength(1);
  });
  test.each([true, false])("dock=%s: sidebar switches the dock and restores a previous session", async (dock) => {
    const { view, sessionScope, a, b } = await world(dock);
    await act(async () => updateLayout(sessionScope, (doc) => openPane(doc, "changes", { kind: PaneKind.Changes, sessionId: a.id, title: "Changes" })));
    await view.findByRole("tab", { name: "Changes" });
    await clickSession(view, b.id);
    await waitFor(() => expect(focused(view.container, b.id)).toBe(true));
    expect(view.queryByRole("tab", { name: "Changes" })).toBeNull();
    expect(view.queryByRole("tab", { name: a.title! })).toBeNull();
    await clickSession(view, a.id);
    await view.findByRole("tab", { name: "Changes" });
    await waitFor(() => expect(window.location.hash).toBe(`#${sessionPath(sessionScope, a.id)}?pane=changes`));
  });

  test("a sidebar subagent opens inside the lead's workspace even when another session is selected", async () => {
    const { demo, view, sessionScope, a, b } = await world(false);
    await clickSession(view, b.id);
    await waitFor(() => expect(focused(view.container, b.id)).toBe(true));
    await demo.client.turns.start({ sessionId: a.id, message: "delegate it" });
    const child = await waitFor(async () => {
      const delegate = (await demo.client.sessions.subagents({ sessionId: a.id })).items[0];
      expect(delegate?.agentState).toBe(DelegateState.Done);
      return delegate!;
    });
    const button = await waitFor(() => {
      const row = view.container.querySelector(`[data-slot=strip-agent][data-session="${child.id}"]`);
      if (row === null) throw new Error("Waiting for the subagent in the sidebar");
      return row;
    });
    fireEvent.click(button);
    await waitFor(() => expect(focused(view.container, child.id)).toBe(true));
    expect(window.location.hash).toBe(`#${panePath(sessionScope, `chat:${child.id}`)}`);
    await clickSession(view, b.id);
    await waitFor(() => expect(focused(view.container, b.id)).toBe(true));
    await clickSession(view, a.id);
    await waitFor(() => expect(focusedChat(view.container, a.id)).toBe(true));
    expect(getLayout(sessionScope).panes[`chat:${child.id}`]).toBeDefined();
  });

  test.each([
    [true, "subagent"],
    [false, "subagent"],
    [true, "tasks"],
    [false, "tasks"],
    [true, "changes"],
    [false, "changes"],
    [true, "closed-chat"],
    [false, "closed-chat"],
  ] as const)("dock=%s: pressing the main session row while %s is active opens and focuses that session's chat tab", async (dock, activeTab) => {
    const { demo, view, sessionScope, a } = await world(dock);
    if (activeTab === "subagent") {
      await demo.client.turns.start({ sessionId: a.id, message: "delegate it" });
      const child = await waitFor(async () => (await demo.client.sessions.subagents({ sessionId: a.id })).items[0]!);
      const button = await waitFor(() => {
        const row = view.container.querySelector(`[data-slot=strip-agent][data-session="${child.id}"]`);
        if (row === null) throw new Error("Waiting for the subagent in the sidebar");
        return row;
      });
      fireEvent.click(button);
      await waitFor(() => expect(focused(view.container, child.id)).toBe(true));
    } else if (activeTab === "tasks") {
      await act(async () => navigate(panePath(sessionScope, projectTasksPaneId(sessionScope.id))));
      await waitFor(() => expect(focusedChat(view.container, a.id)).toBe(false));
    } else if (activeTab === "changes") {
      await act(async () => updateLayout(sessionScope, (doc) => openPane(doc, "changes", { kind: PaneKind.Changes, sessionId: a.id, title: "Changes" })));
      await waitFor(() => expect(focusedChat(view.container, a.id)).toBe(false));
    } else {
      await act(async () => updateLayout(sessionScope, (doc) => closePane(openPane(doc, "changes", { kind: PaneKind.Changes, sessionId: a.id, title: "Changes" }), `chat:${a.id}`)));
      await waitFor(() => expect(view.queryByRole("tab", { name: a.title! })).toBeNull());
    }
    await clickSession(view, a.id);
    await waitFor(() => expect(focusedChat(view.container, a.id)).toBe(true));
    expect(await view.findByRole("tab", { name: a.title! })).toBeTruthy();
    expect(window.location.hash).toBe(`#${sessionPath(sessionScope, a.id)}`);
  });

  test("switching sessions keeps the original terminal open until its pane is closed", async () => {
    const { demo, view, sessionScope, a, b } = await world(false);
    const terminal = await demo.client.terminals.create({ sessionId: a.id, cols: DEFAULT_COLS, rows: DEFAULT_ROWS });
    await act(async () => updateLayout(sessionScope, (doc) => openPane(doc, "terminal", { kind: PaneKind.Terminal, terminalId: terminal.id, title: "Session terminal" })));
    await view.findByRole("tab", { name: "Session terminal" });
    await clickSession(view, b.id);
    await waitFor(() => expect(focused(view.container, b.id)).toBe(true));
    expect(demo.calls.some((call) => call.method === "terminals.close" && call.params.id === terminal.id)).toBe(false);
    await clickSession(view, a.id);
    await view.findByRole("tab", { name: "Session terminal" });
    await act(async () => updateLayout(sessionScope, (doc) => closePane(doc, "terminal")));
    await waitFor(() => expect(demo.calls.some((call) => call.method === "terminals.close" && call.params.id === terminal.id)).toBe(true));
  });

  test.each([true, false])("dock=%s: selecting a project session opens a single Tasks tab and keeps chat focused", async (dock) => {
    const { view, a, b } = await world(dock);
    await view.findByRole("tab", { name: /^Tasks/ });
    await clickSession(view, b.id);
    await waitFor(() => expect(focused(view.container, b.id)).toBe(true));
    expect(await view.findAllByRole("tab", { name: /^Tasks/ })).toHaveLength(1);
    await clickSession(view, a.id);
    await waitFor(() => expect(focused(view.container, a.id)).toBe(true));
    expect(view.getAllByRole("tab", { name: /^Tasks/ })).toHaveLength(1);
  });

  test.each([true, false])("dock=%s: project Tasks has no close affordance", async (dock) => {
    const { view, scope } = await world(dock);
    await act(async () => navigate(workspacePath(scope)));
    const pinned = await view.findByRole("tab", { name: /^Tasks/ });
    expect(pinned.querySelector("svg.lucide-kanban")).toBeTruthy();
    expect(pinned.querySelector(".dv-default-tab-action,[data-slot=tab-close]")).toBeNull();
  });

  test("dock tab: an orchestrator chat tab shows its decorative role icon and keeps its name", async () => {
    const { view, a } = await world(true);
    const tab = view.getByRole("tab", { name: a.title ?? "" });
    await waitFor(() => expect(tab.querySelector("svg[data-tab-icon].lucide-bot")).toBeTruthy());
    expect(tab.querySelector("svg[data-tab-icon]")?.getAttribute("aria-hidden")).toBe("true");
  }, 30_000);

  test.each([true, false])("dock=%s: rail routes select independent scoped tab sets", async (dock) => {
    const { view, scope, a, loose } = await world(dock);
    fireEvent.click(view.getByRole("button", { name: "Projects" }));
    await view.findByRole("region", { name: "Projects" });
    expect(view.container.querySelector("[data-pane-id]")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Chats" }));
    await waitFor(() => expect(window.location.hash).toBe("#/chats"));
    await clickSession(view, loose.id); await waitFor(() => expect(focused(view.container, loose.id)).toBe(true));
    expect(view.queryByRole("tab", { name: /^Tasks/ })).toBeNull();
    await act(async () => { navigate(workspacePath(scope)); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await view.findByRole("tab", { name: /^Tasks/ });
    await clickSession(view, a.id);
    await waitFor(() => expect(focused(view.container, a.id)).toBe(true));
    expect(Object.keys(getLayout({ ...GLOBAL_WORKSPACE, sessionId: loose.id }).panes)).toHaveLength(1);
  }, 20_000);

  test.each([true, false])("dock=%s: New session uses a draft in the domain dock", async (dock) => {
    const { view, scope, a, b } = await world(dock);
    await clickSession(view, b.id); await waitFor(() => expect(focused(view.container, b.id)).toBe(true));
    const button = view.container.querySelector<HTMLAnchorElement>("a[data-new-session]")!;
    await act(async () => { fireEvent.click(button); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitFor(() => expect(window.location.hash).toBe(`#/projects/${scope.id}/new`));
    const draft = await waitFor(() => { const found = view.container.querySelector<HTMLElement>("[data-pane-id='chat:new'][data-focused='true']"); if (!found) throw new Error("Waiting for the draft tab"); return found; });
    expect(draft.querySelector("section[aria-label='New session']")).toBeTruthy();
    const chats = Object.values(getLayout(scope).panes).filter((ref) => ref.kind === PaneKind.Chat);
    expect(chats.some((ref) => ref.sessionId === undefined)).toBe(true);
    expect(view.container.querySelector(`[data-pane-session="${b.id}"]`)).toBeNull();
    await clickSession(view, a.id); await waitFor(() => expect(focused(view.container, a.id)).toBe(true));
    expect(window.location.hash).toBe(`#${sessionPath(scope, a.id)}`);
  }, 30_000);

  test("modified session anchors retain browser navigation and normal same-path click has no extra history", async () => {
    const { view, a } = await world(false);
    const length = window.history.length;
    const anchor = view.container.querySelector<HTMLAnchorElement>(`[data-slot=sidebar-chats] a[href="#/sessions/${a.id}"]`)!;
    await clickSession(view, a.id);
    await waitFor(() => expect(focused(view.container, a.id)).toBe(true));
    expect(window.history.length).toBe(length);
    const modified = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
    await act(async () => { anchor.dispatchEvent(modified); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(modified.defaultPrevented).toBe(false);
  });
});
