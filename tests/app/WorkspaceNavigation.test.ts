import { afterEach, describe, expect, test } from "bun:test";
import { AgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { createWorkspaceNavigation } from "@agent-harness/app/features/navigation/Controller";
import { CHATS_PATH, GLOBAL_WORKSPACE, panePath, parseWorkspaceRoute, sessionPath, sessionsBesidePath, workspacePath } from "@agent-harness/app/features/navigation/Routes";
import { NavigationEventKind, NavigationPhase, navigationTransition } from "@agent-harness/app/features/navigation/State";
import type { NavigationState } from "@agent-harness/app/features/navigation/State";
import { Axis, LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { closePane, defaultLayout, focusPane, groupsOf, openPane, openSessionPane, splitActive } from "@agent-harness/app/features/layout/Layout";
import { getLayout, resetLayouts, updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { projectTasksPaneId } from "@agent-harness/app/features/layout/ProjectTasksIdentity";
import { reconcileProjectTasks } from "@agent-harness/app/features/layout/ProjectTasks";
import { fromDockview, toDockview } from "@agent-harness/app/features/layout/DockviewAdapter";
import { keys } from "@agent-harness/app/client/Query";
import { resetPluginState, setDurableStore, writePluginState } from "@agent-harness/app/lib/PluginState";

const stops: (() => void)[] = [];
afterEach(() => { stops.splice(0).forEach((stop) => stop()); resetLayouts(); setDurableStore(null); resetPluginState(); });
const projectScope = (id: string) => ({ kind: LayoutScopeKind.Project, id });
function owner(client: AgentClient) {
  const history: { path: string; replace: boolean }[] = [];
  const queries = createQueryClient();
  const nav = createWorkspaceNavigation(client, queries, (path, replace) => history.push({ path, replace }));
  stops.push(() => { nav.stop(); queries.clear(); });
  return { nav, history, queries };
}

describe("workspace addresses", () => {
  test.each([
    ["/chats", "workspace"], ["/chats/new", "new"], ["/chats/sessions/a", "workspace"],
    ["/projects", "projects"], ["/projects/p", "workspace"], ["/projects/p/new", "new"], ["/projects/p/sessions/a", "workspace"],
    ["/sessions", "new"], ["/sessions/a", "legacy_session"], ["/sessions/all", "auxiliary"], ["/board", "legacy_board"],
    ["/settings?tab=projects&project=p", "auxiliary"], ["/x/hello/panel", "auxiliary"], ["/chats/missing", "invalid"], ["/chats/sessions/%", "invalid"], ["/projects/%GG", "invalid"],
  ] as const)("%s is %s", (path, kind) => expect(parseWorkspaceRoute(path).kind).toBe(kind));
  test("encoded project/session/pane identifiers round-trip exactly once", () => {
    const scope = projectScope("a/b ?");
    expect(parseWorkspaceRoute(sessionPath(scope, "c/d ?"))).toEqual({ kind: "workspace", scope, selection: { kind: "session", sessionId: "c/d ?" } });
    expect(parseWorkspaceRoute(panePath(scope, "plugin:a/b"))).toEqual({ kind: "workspace", scope, selection: { kind: "pane", paneId: "plugin:a/b" } });
  });
});

describe("navigation lifecycle", () => {
  test("an explicit session address wins resume; a deleted boot project returns to the list", async () => {
    const demo = createDemoBackend({ validate: true });
    const a = (await demo.client.sessions.create({ title: "Explicit" })).session;
    writePluginState("app", "navigation.last_route", "/projects/gone");
    const { nav } = owner(demo.client);
    await nav.request(sessionPath(GLOBAL_WORKSPACE, a.id), "observed");
    expect(nav.snapshot().target).toBe(sessionPath(GLOBAL_WORKSPACE, a.id));
    writePluginState("app", "navigation.last_route", "/projects/gone");
    await nav.request("/", "observed");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(nav.snapshot()).toMatchObject({ phase: "ready", target: "/projects" });
  });
  const initial: NavigationState = { phase: NavigationPhase.Resolving, requestId: 2, target: "/chats", previous: null };
  test.each([NavigationEventKind.Missing, NavigationEventKind.Failed] as const)("old %s is ignored", (kind) => {
    expect(navigationTransition(initial, kind === NavigationEventKind.Missing ? { kind, requestId: 1 } : { kind, requestId: 1, error: "late" })).toBe(initial);
  });
  test("teardown is terminal", () => {
    const stopped = navigationTransition(initial, { kind: NavigationEventKind.Stopped });
    expect(navigationTransition(stopped, { kind: NavigationEventKind.Requested, requestId: 3, target: "/projects" })).toBe(stopped);
  });
  test("a delayed A cannot open a pane after B resolves", async () => {
    const demo = createDemoBackend({ validate: true });
    const a = (await demo.client.sessions.create({ title: "A" })).session;
    const b = (await demo.client.sessions.create({ title: "B" })).session;
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const client = { ...demo.client, sessions: { ...demo.client.sessions, get: async (input: { sessionId: string }) => { if (input.sessionId === a.id) await wait; return demo.client.sessions.get(input); } } } as AgentClient;
    const { nav } = owner(client);
    const first = nav.request(`/sessions/${a.id}`);
    await nav.request(`/sessions/${b.id}`);
    release(); await first;
    expect(nav.snapshot().target).toBe(sessionPath(GLOBAL_WORKSPACE, b.id));
    expect(Object.values(getLayout(GLOBAL_WORKSPACE).panes).map((pane) => pane.sessionId)).toEqual([b.id]);
  });
  test.each([["session_not_found", NavigationPhase.Missing], ["network_error", NavigationPhase.Failed]] as const)("%s creates no wrong-scope pane and retry succeeds", async (code, phase) => {
    const demo = createDemoBackend({ validate: true });
    const session = (await demo.client.sessions.create({ title: "Retry" })).session;
    let fail = true;
    const client = { ...demo.client, sessions: { ...demo.client.sessions, get: async (input: { sessionId: string }) => { if (fail) throw new AgentError({ code, message: "fixture" }); return demo.client.sessions.get(input); } } } as AgentClient;
    const { nav } = owner(client);
    await nav.request(`/sessions/${session.id}`);
    expect(nav.snapshot().phase).toBe(phase);
    expect(Object.keys(getLayout(GLOBAL_WORKSPACE).panes)).toHaveLength(0);
    fail = false; await nav.request(nav.snapshot().target, "replace", true);
    expect(nav.snapshot().phase).toBe(NavigationPhase.Ready);
  });
});

describe("scope-resolved activation", () => {
  test("explicit multi-session split resolves each scope and keeps duplicate semantics separate", async () => {
    const demo = createDemoBackend({ validate: true });
    const p = await demo.client.projects.create({ name: "Project" });
    const a = (await demo.client.sessions.create({ title: "First", project: p.id })).session;
    const b = (await demo.client.sessions.create({ title: "Second", project: p.id })).session;
    const { nav } = owner(demo.client);
    await nav.request(`/sessions/${a.id}`);
    await nav.request(sessionsBesidePath([a.id, b.id])!);
    const doc = getLayout(projectScope(p.id));
    expect(Object.values(doc.panes).filter((ref) => ref.kind === PaneKind.Chat).map((ref) => ref.sessionId)).toEqual([a.id, a.id, b.id]);
    expect(groupsOf(doc.dock)).toHaveLength(3);
    expect(Object.keys(getLayout(GLOBAL_WORKSPACE).panes)).toHaveLength(0);
    expect(nav.snapshot().target).toBe(sessionPath(projectScope(p.id), b.id));
  });
  test.each([true, false])("confirmed legacy transfer requires durable destination=%s and preserves unrelated refs", async (confirmed) => {
    setDurableStore(confirmed ? { put: () => undefined, putConfirmed: async () => undefined, remove: () => undefined, clear: () => undefined, all: async () => ({}) } : null);
    const demo = createDemoBackend({ validate: true });
    const p = await demo.client.projects.create({ name: "Project" });
    const a = (await demo.client.sessions.create({ title: "Migrated", project: p.id })).session;
    updateLayout(GLOBAL_WORKSPACE, (doc) => openPane(openSessionPane(doc, a.id, { mode: "open-or-activate" }), "browser", { kind: PaneKind.Browser, url: "http://localhost:9000" }));
    const { nav } = owner(demo.client);
    await nav.request(`/sessions/${a.id}`);
    expect(getLayout(projectScope(p.id)).panes[`chat:${a.id}`]?.sessionId).toBe(a.id);
    expect(getLayout(GLOBAL_WORKSPACE).panes.browser?.url).toBe("http://localhost:9000");
    expect(getLayout(GLOBAL_WORKSPACE).panes[`chat:${a.id}`] !== undefined).toBe(!confirmed);
  });
  test("a current project deletion returns to project list without mounting an unbound fallback", async () => {
    const demo = createDemoBackend({ validate: true });
    const p = await demo.client.projects.create({ name: "Deleted" });
    const a = (await demo.client.sessions.create({ title: "Survives", project: p.id })).session;
    const { nav } = owner(demo.client);
    await nav.request(`/sessions/${a.id}`);
    await demo.client.projects.remove({ projectId: p.id });
    await nav.request(nav.snapshot().target, "replace", true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(nav.snapshot()).toMatchObject({ phase: "ready", target: "/projects" });
    expect(Object.keys(getLayout(GLOBAL_WORKSPACE).panes)).toHaveLength(0);
  });
  test("membership invalidation re-resolves only the current route into the new project", async () => {
    const demo = createDemoBackend({ validate: true });
    const p = await demo.client.projects.create({ name: "Old" });
    const q = await demo.client.projects.create({ name: "New" });
    const a = (await demo.client.sessions.create({ title: "Moved", project: p.id })).session;
    let moved = false;
    const client = { ...demo.client, sessions: { ...demo.client.sessions, project: { ...demo.client.sessions.project, get: async (input: { sessionId: string }) => moved ? { project: { id: q.id } } : demo.client.sessions.project.get(input) } } } as AgentClient;
    const { nav, queries } = owner(client);
    await nav.request(`/sessions/${a.id}`);
    moved = true;
    await queries.invalidateQueries({ queryKey: keys.sessions.all });
    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => { stop(); reject(new Error("Membership refresh did not settle")); }, 1_000);
      const stop = nav.subscribe(() => { if (nav.snapshot().phase === "ready") { clearTimeout(deadline); stop(); resolve(); } });
    });
    expect(nav.snapshot().target).toBe(sessionPath(projectScope(q.id), a.id));
  });
  test("two projects and loose chat keep separate tab sets and project list never chooses a dock", async () => {
    const demo = createDemoBackend({ validate: true });
    const p = await demo.client.projects.create({ name: "One" });
    const q = await demo.client.projects.create({ name: "Two" });
    const a = (await demo.client.sessions.create({ title: "A", project: p.id })).session;
    const b = (await demo.client.sessions.create({ title: "B", project: q.id })).session;
    const loose = (await demo.client.sessions.create({ title: "Loose" })).session;
    const { nav } = owner(demo.client);
    for (const id of [a.id, b.id, loose.id]) await nav.request(`/sessions/${id}`);
    for (const [scope, id] of [[projectScope(p.id), a.id], [projectScope(q.id), b.id], [GLOBAL_WORKSPACE, loose.id]] as const) {
      expect(Object.values(getLayout(scope).panes).filter((ref) => ref.kind === PaneKind.Chat).map((ref) => ref.sessionId)).toEqual([id]);
      expect(Object.values(getLayout(scope).panes).filter((ref) => ref.kind === PaneKind.Tasks)).toHaveLength(scope.kind === LayoutScopeKind.Project ? 1 : 0);
    }
    await nav.request("/projects"); expect(nav.snapshot().phase === "ready" && nav.snapshot()).toMatchObject({ route: { kind: "projects" } });
  });
  test("Tasks and Changes associations never replace a real chat, and repeated clicks retain all tabs", async () => {
    const demo = createDemoBackend({ validate: true });
    const p = await demo.client.projects.create({ name: "One" });
    const a = (await demo.client.sessions.create({ title: "Actual A", project: p.id })).session;
    const b = (await demo.client.sessions.create({ title: "Actual B", project: p.id })).session;
    const scope = projectScope(p.id);
    const { nav } = owner(demo.client);
    await nav.request(`/sessions/${a.id}`);
    updateLayout(scope, (doc) => openPane(doc, "changes", { kind: PaneKind.Changes, sessionId: a.id }));
    await nav.request(`/sessions/${a.id}`);
    expect(getLayout(scope).panes[getLayout(scope).active!]?.kind).toBe(PaneKind.Chat);
    await nav.request(`/sessions/${b.id}`); await nav.request(`/sessions/${a.id}`);
    expect(Object.values(getLayout(scope).panes).filter((ref) => ref.kind === PaneKind.Chat)).toHaveLength(2);
    expect(getLayout(scope).panes[getLayout(scope).active!]?.title).toBe("Actual A");
    updateLayout(scope, (doc) => focusPane(doc, projectTasksPaneId(p.id)));
    await nav.request(nav.snapshot().target === panePath(scope, projectTasksPaneId(p.id)) ? sessionPath(scope, a.id) : "invalid");
    expect(getLayout(scope).panes[getLayout(scope).active!]?.sessionId).toBe(a.id);
  });
  test("normal activation exceeds eight identities, cross-group activation focuses the matching group", () => {
    let doc = defaultLayout(GLOBAL_WORKSPACE);
    for (let i=0;i<12;i++) doc = openSessionPane(doc, String(i), { mode: "open-or-activate" });
    doc = splitActive(doc, Axis.Row, "other", { kind: PaneKind.Chat, sessionId: "other" });
    const activated = openSessionPane(doc, "0", { mode: "open-or-activate" });
    expect(Object.keys(activated.panes)).toHaveLength(13);
    expect(activated.active).toBe("chat:0");
    expect(groupsOf(activated.dock)[0]?.active).toBe("chat:0");
  });
  test("a project Tasks survives model and library removal without resurrecting other tabs", () => {
    const scope = projectScope("p");
    const doc = openSessionPane(reconcileProjectTasks(defaultLayout(scope)), "a", { mode: "open-or-activate" });
    const tasks = projectTasksPaneId("p");
    expect(closePane(doc, tasks)).toBe(doc);
    const json = toDockview(doc); json.panels = {}; json.grid.root = { type: "leaf", size: 1000, data: { id: "removed", views: [] } };
    const restored = fromDockview(json, doc);
    expect(Object.keys(restored.panes)).toEqual([tasks]);
  });
});
