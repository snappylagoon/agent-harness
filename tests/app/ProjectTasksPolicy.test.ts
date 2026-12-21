import { describe, expect, test } from "bun:test";

import { Axis, LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { closePane, defaultLayout, groupsOf, normalize } from "@agent-harness/app/features/layout/Layout";
import type { DockGroup, LayoutDoc, PaneRef } from "@agent-harness/app/features/layout/Layout";
import { reconcileProjectTasks } from "@agent-harness/app/features/layout/ProjectTasks";
import { isProjectTasksPane, projectTasksPaneId } from "@agent-harness/app/features/layout/ProjectTasksIdentity";

const canonical = projectTasksPaneId("p");
const group = (id: string, tabs: string[], active = tabs[0] ?? null): DockGroup => ({ type: "group", id, tabs, active });
const task = (sessionId: string): PaneRef => ({ kind: PaneKind.Tasks, title: "Tasks (9)", sessionId });
const make = (project: boolean, tasks: Record<string, PaneRef>, active: string | null = "chat"): LayoutDoc => ({
  ...defaultLayout({ kind: project ? LayoutScopeKind.Project : LayoutScopeKind.Global, id: project ? "p" : "" }),
  panes: { ...tasks, chat: { kind: PaneKind.Chat, sessionId: "unresolved-session" } },
  dock: group("g1", [...Object.keys(tasks), "chat"], active),
  active,
});

describe("project Tasks policy", () => {
  test("a project session opens Tasks beside its chat and removes it when its chat closes", () => {
    const doc = make(true, {});
    const scoped = { ...doc, scope: { ...doc.scope, sessionId: "unresolved-session" } };
    const next = reconcileProjectTasks(scoped);
    expect(groupsOf(next.dock)[0]?.tabs).toEqual([canonical, "chat"]);
    expect(next.active).toBe("chat");
    expect(isProjectTasksPane(next, canonical)).toBe(true);
    expect(reconcileProjectTasks(next)).toBe(next);
    expect(reconcileProjectTasks(closePane(next, "chat")).panes).toEqual({});
  });

  test("retains the live project task count without keeping a session association", () => {
    const doc = make(true, { [canonical]: { kind: PaneKind.Tasks, title: "Tasks (9)" } });
    expect(reconcileProjectTasks(doc).panes[canonical]).toEqual({ kind: PaneKind.Tasks, title: "Tasks (9)" });
  });
  test.each([
    ["Chats without Tasks", false, {}],
    ["Chats with legacy Tasks", false, { old: task("s") }],
    ["Chats with stray project Tasks", false, { [canonical]: { kind: PaneKind.Tasks } }],
    ["project without Tasks", true, {}],
    ["project with multiple legacy Tasks", true, { a: task("a"), b: task("b") }],
    ["project with malformed canonical Tasks", true, { [canonical]: task("wrong") }],
    ["project with wrong project Tasks", true, { [projectTasksPaneId("other")]: { kind: PaneKind.Tasks } }],
    ["project with canonical and duplicate Tasks", true, { a: task("a"), [canonical]: { kind: PaneKind.Tasks, title: "Tasks" } }],
  ] as const)("%s", (_name, project, tasks) => {
    const doc = make(project, tasks);
    const next = reconcileProjectTasks(doc);
    const ids = Object.keys(next.panes).filter((id) => next.panes[id]?.kind === PaneKind.Tasks);
    expect(ids).toEqual(project ? [canonical] : []);
    if (project) expect(next.panes[canonical]).toEqual({ kind: PaneKind.Tasks, title: "Tasks" });
    expect(next.panes.chat).toBe(doc.panes.chat);
    expect(next.active).toBe("chat");
    expect(reconcileProjectTasks(next)).toBe(next);
  });

  test.each([false, true])("legacy active Tasks gets valid focus, project=%s", (project) => {
    const next = reconcileProjectTasks(make(project, { old: task("gone") }, "old"));
    expect(next.active).toBe(project ? canonical : "chat");
    expect(groupsOf(next.dock)[0]?.active).toBe(next.active);
  });

  test.each([false, true])("an empty workspace is independent of sessions, project=%s", (project) => {
    const doc = defaultLayout({ kind: project ? LayoutScopeKind.Project : LayoutScopeKind.Global, id: project ? "p" : "" });
    const next = reconcileProjectTasks(doc);
    expect(Object.keys(next.panes)).toEqual(project ? [canonical] : []);
    expect(next.active).toBe(project ? canonical : null);
    if (!project) expect(next).toBe(doc);
  });

  test("prunes extra Tasks-only groups while keeping non-Tasks identity, order and focus", () => {
    const refs: Record<string, PaneRef> = {
      chat: { kind: PaneKind.Chat, sessionId: "not-yet-resolved" },
      browser: { kind: PaneKind.Browser, url: "https://example.test" },
      terminal: { kind: PaneKind.Terminal, terminalId: "running" },
      plugin: { kind: PaneKind.Plugin, pluginEntry: "disabled/pane" },
    };
    const doc: LayoutDoc = {
      ...make(true, {}),
      panes: { old: task("a"), duplicate: task("b"), ...refs },
      dock: { type: "split", direction: Axis.Row, sizes: [1, 1, 1], children: [group("kept", ["old", "chat", "browser"]), group("pruned", ["duplicate"]), group("other", ["terminal", "plugin"], "plugin")] },
      active: "plugin",
    };
    const next = reconcileProjectTasks(doc);
    expect(groupsOf(next.dock).map(({ id, tabs }) => [id, tabs])).toEqual([["kept", [canonical, "chat", "browser"]], ["other", ["terminal", "plugin"]]]);
    for (const [id, ref] of Object.entries(refs)) expect(next.panes[id]).toBe(ref);
    expect(next.active).toBe("plugin");
  });

  test("a moved canonical tab keeps its group and position", () => {
    const doc = make(true, { [canonical]: { kind: PaneKind.Tasks, title: "Tasks" } });
    const moved = { ...doc, dock: group("moved", ["chat", canonical], "chat") };
    expect(reconcileProjectTasks(moved)).toBe(moved);
  });

  test.each([false, true])("a legacy Tasks-only workspace needs no session, project=%s", (project) => {
    const doc = { ...make(project, {}), panes: { old: task("deleted") }, dock: group("legacy", ["old"]), active: "old" };
    const next = reconcileProjectTasks(doc);
    expect(Object.keys(next.panes)).toEqual(project ? [canonical] : []);
    expect(next.active).toBe(project ? canonical : null);
    expect(groupsOf(next.dock)).toHaveLength(1);
  });

  test.each(["panel", "group", "all"])("reconciles library %s close without resurrecting sessions", (closed) => {
    const doc = reconcileProjectTasks(make(true, {}));
    const tabs = closed === "all" ? [] : closed === "group" ? ["browser"] : ["chat", "browser"];
    const changed = normalize({ ...doc, panes: { ...doc.panes, browser: { kind: PaneKind.Browser, url: "https://example.test" } }, dock: group("remaining", tabs), active: tabs[0] ?? null });
    const next = reconcileProjectTasks(changed);
    expect(Object.keys(next.panes).sort()).toEqual([...tabs, canonical].sort());
    expect(reconcileProjectTasks(next)).toBe(next);
  });

  test("identity is scope/id only and does not depend on session or pane payload", () => {
    const project = make(true, {});
    expect(isProjectTasksPane(project, canonical)).toBe(true);
    expect(isProjectTasksPane(project, "tasks:session")).toBe(false);
    expect(isProjectTasksPane(project, projectTasksPaneId("other"))).toBe(false);
    expect(isProjectTasksPane(make(false, {}), canonical)).toBe(false);
  });
});
