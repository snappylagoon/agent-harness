import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, pressTab, render, waitFor } from "./Dom";
import { act } from "react";
import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { resetLayouts, getLayout, updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { Axis, LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { openPane, splitActive } from "@agent-harness/app/features/layout/Layout";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import { navigate } from "@agent-harness/app/router/Router";
import { sessionPath, workspacePath, GLOBAL_WORKSPACE } from "@agent-harness/app/features/navigation/Routes";

beforeEach(() => { window.history.replaceState(null, "", "#/chats"); resetPluginState(); resetLayouts(); });
afterEach(() => { cleanup(); resetLayouts(); resetFlags(); });
async function world(dock: boolean) {
  setFlag("dockEnabled", dock);
  const demo = createDemoBackend({ validate: true });
  const p = await demo.client.projects.create({ name: "Project One" });
  const q = await demo.client.projects.create({ name: "Project Two" });
  const a = (await demo.client.sessions.create({ title: "First project session", project: p.id, agent: "orchestrator" })).session;
  const b = (await demo.client.sessions.create({ title: "Second project session", project: p.id })).session;
  const loose = (await demo.client.sessions.create({ title: "Loose session" })).session;
  const scope = { kind: LayoutScopeKind.Project, id: p.id };
  window.history.replaceState(null, "", `#${sessionPath(scope, a.id)}`);
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Isolated navigation fixture", dispose: () => demo.client.close() }} />);
  await view.findByRole("textbox", { name: "Message" }, { timeout: 10_000 });
  return { demo, view, p, q, a, b, loose, scope };
}
const focused = (root: HTMLElement, sessionId: string): boolean => root.querySelector(`[data-pane-session="${sessionId}"][data-focused="true"]`) !== null;
async function clickSession(view: ReturnType<typeof render>, id: string) {
  const link = await waitFor(() => { const found = view.container.querySelector<HTMLAnchorElement>(`[data-slot=sidebar-chats] a[href="#/sessions/${id}"]`); if (!found) throw new Error("Waiting for sidebar session"); return found; });
  await act(async () => { fireEvent.click(link); await new Promise((resolve) => setTimeout(resolve, 0)); });
}

describe("real route-owned sidebar activation", () => {
  test.each([true, false])("dock=%s: middle click closes a tab and Ctrl+Shift+T reopens it", async (dock) => {
    const { view, scope, b } = await world(dock);
    await act(async () => updateLayout(scope, (doc) => openPane(doc, "recent", { kind: PaneKind.Chat, sessionId: b.id, title: b.title! })));
    const tab = await view.findByRole("tab", { name: b.title! });
    await act(async () => {
      const target = dock ? tab.querySelector(".dv-default-tab-content")! : tab;
      fireEvent.mouseDown(target, { button: 1 });
      fireEvent(target, new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
    });
    await waitFor(() => expect(view.queryByRole("tab", { name: b.title! })).toBeNull());
    await act(async () => { fireEvent.keyDown(window, { key: "T", ctrlKey: true, shiftKey: true }); });
    await view.findByRole("tab", { name: b.title! });
    expect(getLayout(scope).active).toBe("recent");
  });

  test.each([true, false])("dock=%s: split groups share exactly one main-header sidebar control", async (dock) => {
    const { view, scope, a } = await world(dock);
    await act(async () => updateLayout(scope, (doc) => splitActive(doc, Axis.Row, "split-chat", { kind: PaneKind.Chat, sessionId: a.id, title: "Second view" })));
    await waitFor(() => expect(view.container.querySelectorAll("[data-main-sidebar-toggle]")).toHaveLength(1));
    expect(view.container.querySelector("[data-workspace-main-control] [data-main-sidebar-toggle]")).toBeTruthy();
    if (dock) expect(view.container.querySelectorAll("[data-workspace-main-space]")).toHaveLength(1);
  });
  test.each([[true, "tasks"], [false, "tasks"], [true, "changes"], [false, "changes"]] as const)("dock=%s: a row activates the actual chat from %s", async (dock, association) => {
    const { view, scope, a } = await world(dock);
    const tasks = await view.findByRole("tab", { name: /^Tasks/ });
    await act(async () => {
      if (association === "changes") updateLayout(scope, (doc) => openPane(doc, "changes", { kind: PaneKind.Changes, sessionId: a.id }));
      else if (dock) pressTab(tasks); else fireEvent.click(tasks);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await clickSession(view, a.id);
    await waitFor(() => expect(focused(view.container, a.id)).toBe(true));
  });

  test.each([true, false])("dock=%s: absent sessions append and existing sessions reactivate", async (dock) => {
    const { view, scope, a, b } = await world(dock);
    await clickSession(view, b.id); await waitFor(() => expect(focused(view.container, b.id)).toBe(true));
    await clickSession(view, a.id); await waitFor(() => expect(focused(view.container, a.id)).toBe(true));
    expect(Object.values(getLayout(scope).panes).filter((ref) => ref.kind === PaneKind.Chat)).toHaveLength(2);
    expect(view.queryByRole("tab", { name: "Orchestrator" })).toBeNull();
  });

  test.each([true, false])("dock=%s: project Tasks has no close affordance", async (dock) => {
    const { view } = await world(dock);
    const pinned = view.getByRole("tab", { name: /^Tasks/ });
    expect(pinned.querySelector("svg.lucide-kanban")).toBeTruthy();
    expect(pinned.querySelector(".dv-default-tab-action,[data-slot=tab-close]")).toBeNull();
  });

  test("dock tab: an orchestrator chat tab shows its decorative role icon and keeps its name", async () => {
    const { view, a } = await world(true);
    const tab = view.getByRole("tab", { name: a.title ?? "" });
    await waitFor(() => expect(tab.querySelector("svg[data-tab-icon].lucide-robot-arm")).toBeTruthy());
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
    await waitFor(() => expect(focused(view.container, a.id)).toBe(true));
    expect(window.location.hash).toBe(`#${sessionPath(scope, a.id)}`);
    expect(Object.keys(getLayout(GLOBAL_WORKSPACE).panes)).toHaveLength(1);
  }, 20_000);

  test.each([true, false])("dock=%s: New session opens a draft tab and keeps the open tabs", async (dock) => {
    const { view, scope, a, b } = await world(dock);
    await clickSession(view, b.id); await waitFor(() => expect(focused(view.container, b.id)).toBe(true));
    const button = view.container.querySelector<HTMLAnchorElement>("a[data-new-session]")!;
    await act(async () => { fireEvent.click(button); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await waitFor(() => expect(window.location.hash).toBe(`#/projects/${scope.id}/new`));
    const draft = await waitFor(() => { const found = view.container.querySelector<HTMLElement>("[data-pane-id='chat:new'][data-focused='true']"); if (!found) throw new Error("Waiting for the draft tab"); return found; });
    expect(draft.querySelector("section[aria-label='New session']")).toBeTruthy();
    const chats = Object.values(getLayout(scope).panes).filter((ref) => ref.kind === PaneKind.Chat);
    expect(chats.map((ref) => ref.sessionId).sort()).toEqual([a.id, b.id, undefined].sort());
    expect(view.container.querySelector(`[data-pane-session="${a.id}"]`)).toBeTruthy();
    expect(view.container.querySelector(`[data-pane-session="${b.id}"]`)).toBeTruthy();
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
