import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { AgentError, DEFAULT_PROJECT_AGENT } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { createWorkspaceNavigation, navigationWait, refreshTiming } from "@agent-harness/app/features/navigation/Controller";
import { CHATS_PATH, GLOBAL_WORKSPACE, panePath, parseWorkspaceRoute, newSessionPath, SessionPlacement, sessionPaneRequestPath, sessionPath, workspacePath } from "@agent-harness/app/features/navigation/Routes";
import { NavigationEventKind, NavigationPhase, displayedNavigation, navigationTransition } from "@agent-harness/app/features/navigation/State";
import type { NavigationEvent, NavigationState } from "@agent-harness/app/features/navigation/State";
import { Axis, LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { closePane, defaultLayout, draftPaneOf, groupsOf, openPane, openSessionPane, splitActive } from "@agent-harness/app/features/layout/Layout";
import { flushLayouts, getLayout, resetLayouts, setLayout, updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { projectTasksPaneId } from "@agent-harness/app/features/layout/ProjectTasksIdentity";
import { reconcileProjectTasks } from "@agent-harness/app/features/layout/ProjectTasks";
import { fromDockview, toDockview } from "@agent-harness/app/features/layout/DockviewAdapter";
import { keys } from "@agent-harness/app/client/Query";
import { until } from "./CountingClient";
import { resetPluginState, setDurableStore, writePluginState } from "@agent-harness/app/lib/PluginState";

const stops: (() => void)[] = [];
const timing = { ...refreshTiming, retryMs: [...refreshTiming.retryMs] };
const waitTiming = { ...navigationWait, backoffMs: [...navigationWait.backoffMs] };
beforeEach(() => { Object.assign(refreshTiming, { debounceMs: 20, retryMs: [10, 10] }); Object.assign(navigationWait, { probeMs: 50, backoffMs: [5, 5], ceilingMs: 60_000 }); });
afterEach(() => { Object.assign(refreshTiming, timing); Object.assign(navigationWait, waitTiming); stops.splice(0).forEach((stop) => stop()); resetLayouts(); setDurableStore(null); resetPluginState(); });
const projectScope = (id: string) => ({ kind: LayoutScopeKind.Project, id });
const deadHost = (client: AgentClient): AgentClient => ({ ...client, meta: { ...client.meta, health: async () => { throw new AgentError({ code: "network_error", message: "host down" }); } } }) as AgentClient;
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
    ["/settings?tab=projects&project=p", "auxiliary"], ["/x/hello/panel", "auxiliary"], ["/projects/p/issues", "auxiliary"], ["/chats/missing", "invalid"], ["/chats/sessions/%", "invalid"], ["/projects/%GG", "invalid"],
  ] as const)("%s is %s", (path, kind) => expect(parseWorkspaceRoute(path).kind).toBe(kind));
  test("encoded project/session/pane identifiers round-trip exactly once", () => {
    const scope = projectScope("a/b ?");
    expect(parseWorkspaceRoute(sessionPath(scope, "c/d ?"))).toEqual({ kind: "workspace", scope, selection: { kind: "session", sessionId: "c/d ?" } });
    expect(parseWorkspaceRoute(panePath(scope, "plugin:a/b"))).toEqual({ kind: "workspace", scope, selection: { kind: "pane", paneId: "plugin:a/b" } });
  });
});

describe("initial project session tabs", () => {
  test("new project opens Tasks and a real Orchestrator without a provider turn or Chats pollution", async () => {
    const demo = createDemoBackend({ validate: true });
    const project = await demo.client.projects.create({ name: "Empty" });
    const scope = projectScope(project.id);
    const { nav } = owner(demo.client);
    await nav.request(workspacePath(scope));
    const doc = getLayout(scope);
    const sessionId = doc.projectSetup!.sessionId;
    expect(Object.values(doc.panes).map((pane) => pane.kind)).toEqual([PaneKind.Tasks, PaneKind.Chat]);
    expect((await demo.client.sessions.agent.get({ sessionId })).binding?.agentId).toBe(DEFAULT_PROJECT_AGENT);
    expect((await demo.client.sessions.project.get({ sessionId })).project?.id).toBe(project.id);
    expect((await demo.client.sessions.get({ sessionId })).turnCount).toBe(0);
    expect(Object.keys(getLayout(GLOBAL_WORKSPACE).panes)).toHaveLength(0);
  });
  test("reuses existing identity/title, and closure survives reload, library all-close and navigation", async () => {
    const demo = createDemoBackend({ validate: true });
    const project = await demo.client.projects.create({ name: "Existing" });
    const existing = (await demo.client.sessions.create({ project: project.id, agent: "orchestrator", title: "My lead" })).session;
    const scope = projectScope(project.id);
    const { nav } = owner(demo.client);
    await nav.request(workspacePath(scope));
    expect(getLayout(scope).projectSetup?.sessionId).toBe(existing.id);
    updateLayout(scope, (doc) => closePane(doc, `chat:${existing.id}`));
    const empty = { grid: { orientation: "HORIZONTAL", root: { type: "branch", data: [] } }, panels: {} };
    updateLayout(scope, (doc) => fromDockview(empty, doc));
    setLayout(scope, defaultLayout(scope));
    flushLayouts(); resetLayouts();
    await nav.request(workspacePath(scope));
    expect(Object.values(getLayout(scope).panes).map((pane) => pane.kind)).toEqual([PaneKind.Tasks]);
    expect(getLayout(scope).projectSetup?.sessionId).toBe(existing.id);
    expect((await demo.client.sessions.get({ sessionId: existing.id })).session.title).toBe("My lead");
    expect((await demo.client.sessions.list({ projectId: project.id })).items).toHaveLength(1);
    await nav.request(sessionPath(scope, existing.id));
    expect(getLayout({ ...scope, sessionId: existing.id }).panes[`chat:${existing.id}`]?.title).toBe("My lead");
  });
  test("late P initialization cannot write P or select it after Q; returning to P reuses the session", async () => {
    const demo = createDemoBackend({ validate: true });
    const p = await demo.client.projects.create({ name: "P" });
    const q = await demo.client.projects.create({ name: "Q" });
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    const client = { ...demo.client, projects: { ...demo.client.projects, orchestrator: { ensure: async (input: { projectId: string }) => {
      const made = await demo.client.projects.orchestrator.ensure(input);
      if (input.projectId === p.id) { entered(); await delayed; }
      return made;
    } } } } as AgentClient;
    const { nav } = owner(client);
    const first = nav.request(workspacePath(projectScope(p.id)));
    await started;
    await nav.request(workspacePath(projectScope(q.id)));
    release(); await first;
    expect(nav.snapshot().target).toContain(`/projects/${q.id}`);
    expect(getLayout(projectScope(p.id)).projectSetup).toBeUndefined();
    expect(Object.values(getLayout(projectScope(p.id)).panes).filter((pane) => pane.kind === PaneKind.Chat)).toHaveLength(0);
    await nav.request(workspacePath(projectScope(p.id)));
    expect((await demo.client.sessions.list({ projectId: p.id })).items).toHaveLength(1);
    expect(getLayout(projectScope(p.id)).projectSetup).toBeDefined();
  });
  test.each(["network_error", "agent_not_found", "agent_unresolved", "project_forbidden"])("%s is retryable without a completed marker or fake session", async (code) => {
    const demo = createDemoBackend({ validate: true });
    const project = await demo.client.projects.create({ name: "Retry" });
    let fail = true;
    const client = { ...demo.client, projects: { ...demo.client.projects, orchestrator: { ensure: (input: { projectId: string }) => {
      if (fail) throw new AgentError({ code, message: "fixture" });
      return demo.client.projects.orchestrator.ensure(input);
    } } } } as AgentClient;
    const { nav } = owner(deadHost(client));
    const scope = projectScope(project.id);
    await nav.request(workspacePath(scope));
    expect(nav.snapshot().phase).toBe(NavigationPhase.Failed);
    expect(getLayout(scope).projectSetup).toBeUndefined();
    fail = false;
    await nav.request(workspacePath(scope), "replace", true);
    expect(nav.snapshot().phase).toBe(NavigationPhase.Ready);
    expect(getLayout(scope).projectSetup).toBeDefined();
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
  const ready = { phase: NavigationPhase.Ready, requestId: 1, target: "/chats", route: parseWorkspaceRoute("/chats"), rootId: null } as const;
  const resolving: NavigationState = { phase: NavigationPhase.Resolving, requestId: 2, target: "/chats", previous: ready };
  const refreshing: NavigationState = { phase: NavigationPhase.Refreshing, requestId: 2, target: "/chats", view: ready };
  const resolved = (requestId: number) => ({ kind: NavigationEventKind.Resolved, requestId, target: "/chats", route: ready.route, rootId: null });
  test.each([
    ["ready + refresh of the same target", ready, { kind: NavigationEventKind.Requested, requestId: 2, target: "/chats", refresh: true }, refreshing],
    ["stale ready + refresh clears stale", { ...ready, stale: true }, { kind: NavigationEventKind.Requested, requestId: 2, target: "/chats", refresh: true }, refreshing],
    ["ready + other target", ready, { kind: NavigationEventKind.Requested, requestId: 2, target: "/projects" }, { phase: NavigationPhase.Resolving, requestId: 2, target: "/projects", previous: ready }],
    ["ready + refresh of another target", ready, { kind: NavigationEventKind.Requested, requestId: 2, target: "/projects", refresh: true }, { phase: NavigationPhase.Resolving, requestId: 2, target: "/projects", previous: ready }],
    ["refreshing + resolved", refreshing, resolved(2), { ...ready, requestId: 2 }],
    ["refreshing + newer request of another target", refreshing, { kind: NavigationEventKind.Requested, requestId: 3, target: "/projects" }, { phase: NavigationPhase.Resolving, requestId: 3, target: "/projects", previous: ready }],
    ["refreshing + failed keeps the view", refreshing, { kind: NavigationEventKind.Failed, requestId: 2, error: "x" }, { ...ready, stale: true }],
    ["refreshing + stale", refreshing, { kind: NavigationEventKind.Stale, requestId: 2 }, { ...ready, stale: true }],
    ["refreshing + missing", refreshing, { kind: NavigationEventKind.Missing, requestId: 2 }, { phase: NavigationPhase.Missing, requestId: 2, target: "/chats" }],
    ["refreshing + stale of an older request", refreshing, { kind: NavigationEventKind.Stale, requestId: 1 }, refreshing],
    ["resolving + stale", resolving, { kind: NavigationEventKind.Stale, requestId: 2 }, { ...ready, stale: true }],
    ["resolving + stale of an older request", resolving, { kind: NavigationEventKind.Stale, requestId: 1 }, resolving],
    ["first load + stale", initial, { kind: NavigationEventKind.Stale, requestId: 2 }, initial],
    ["first load + failed", initial, { kind: NavigationEventKind.Failed, requestId: 2, error: "x" }, { phase: NavigationPhase.Failed, requestId: 2, target: "/chats", error: "x" }],
    ["stale ready + new target", { ...ready, stale: true }, { kind: NavigationEventKind.Requested, requestId: 3, target: "/chats" }, { phase: NavigationPhase.Resolving, requestId: 3, target: "/chats", previous: { ...ready, stale: true } }],
    ["resolving + resolved", resolving, resolved(2), { ...ready, requestId: 2 }],
    ["stopped is terminal", { phase: NavigationPhase.Stopped, requestId: 2, target: "/chats" }, { kind: NavigationEventKind.Requested, requestId: 3, target: "/chats", refresh: true }, { phase: NavigationPhase.Stopped, requestId: 2, target: "/chats" }],
  ] as const)("transition table: %s", (_name, from, event, to) => {
    expect(navigationTransition(from as NavigationState, event as NavigationEvent)).toEqual(to);
  });
  test("a refresh of the open session never enters resolving, and a failing one ends ready and stale", async () => {
    const demo = createDemoBackend({ validate: true });
    const a = (await demo.client.sessions.create({ title: "Live" })).session;
    let fail = false;
    const client = { ...demo.client, sessions: { ...demo.client.sessions, get: (input: { sessionId: string }) => { if (!fail) return demo.client.sessions.get(input); throw new AgentError({ code: "network_error", message: "down" }); } } } as AgentClient;
    const { nav, queries } = owner(client);
    await nav.request(sessionPath(GLOBAL_WORKSPACE, a.id));
    const target = nav.snapshot().target;
    const seen: { phase: string; shown: boolean }[] = [];
    nav.subscribe(() => { const s = nav.snapshot(); seen.push({ phase: s.phase, shown: displayedNavigation(s) !== null }); });
    await queries.fetchQuery({ queryKey: keys.sessions.get(a.id), queryFn: () => client.sessions.get({ sessionId: a.id }) });
    await queries.invalidateQueries({ queryKey: keys.sessions.get(a.id) });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(seen.map((s) => s.phase)).toContain(NavigationPhase.Refreshing);
    expect(seen.map((s) => s.phase)).not.toContain(NavigationPhase.Resolving);
    expect(seen.every((s) => s.shown)).toBe(true);
    expect(nav.snapshot()).toMatchObject({ phase: "ready", target });
    seen.length = 0;
    const logged = console.error;
    console.error = () => {};
    try {
      fail = true;
      await queries.invalidateQueries({ queryKey: keys.sessions.get(a.id) });
      await new Promise((resolve) => setTimeout(resolve, 150));
    } finally { console.error = logged; }
    expect(seen.map((s) => s.phase)).not.toContain(NavigationPhase.Failed);
    expect(seen.map((s) => s.phase)).not.toContain(NavigationPhase.Resolving);
    expect(nav.snapshot()).toMatchObject({ phase: "ready", target, stale: true });
  });
  test("a failing background refresh keeps the ready view, retries twice and logs the error", async () => {
    const demo = createDemoBackend({ validate: true });
    const a = (await demo.client.sessions.create({ title: "Keep" })).session;
    let fail = false;
    let calls = 0;
    const client = { ...demo.client, sessions: { ...demo.client.sessions, get: (input: { sessionId: string }) => { if (!fail) return demo.client.sessions.get(input); calls += 1; throw new AgentError({ code: "network_error", message: "down" }); } } } as AgentClient;
    const { nav } = owner(client);
    await nav.request(sessionPath(GLOBAL_WORKSPACE, a.id));
    const target = nav.snapshot().target;
    const phases: string[] = [];
    nav.subscribe(() => phases.push(nav.snapshot().phase));
    const logged = console.error;
    const lines: string[] = [];
    console.error = (line: string) => { lines.push(line); };
    try {
      fail = true;
      await nav.request(target, "replace", true);
      await new Promise((resolve) => setTimeout(resolve, 150));
    } finally { console.error = logged; }
    expect(calls).toBe(3);
    expect(phases).not.toContain(NavigationPhase.Failed);
    expect(nav.snapshot()).toMatchObject({ phase: "ready", target, stale: true });
    expect(lines[0]).toContain("down");
    fail = false;
    await nav.request(target, "replace", true);
    expect(nav.snapshot()).toMatchObject({ phase: "ready", target });
    expect((nav.snapshot() as { stale?: true }).stale).toBeUndefined();
  });
  test("an invalidation of an unrelated session does not refresh the route", async () => {
    const demo = createDemoBackend({ validate: true });
    const a = (await demo.client.sessions.create({ title: "A" })).session;
    const b = (await demo.client.sessions.create({ title: "B" })).session;
    let gets = 0;
    const client = { ...demo.client, sessions: { ...demo.client.sessions, get: (input: { sessionId: string }) => { gets += 1; return demo.client.sessions.get(input); } } } as AgentClient;
    const { nav, queries } = owner(client);
    await nav.request(sessionPath(GLOBAL_WORKSPACE, a.id));
    await queries.fetchQuery({ queryKey: keys.sessions.get(b.id), queryFn: () => demo.client.sessions.get({ sessionId: b.id }) });
    const before = gets;
    await queries.invalidateQueries({ queryKey: keys.sessions.get(b.id) });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(gets).toBe(before);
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
    expect(Object.keys(getLayout({ ...GLOBAL_WORKSPACE, sessionId: a.id }).panes)).toHaveLength(0);
    expect(Object.values(getLayout({ ...GLOBAL_WORKSPACE, sessionId: b.id }).panes).map((pane) => pane.sessionId)).toEqual([b.id]);
  });
  test.each([["session_not_found", NavigationPhase.Missing], ["network_error", NavigationPhase.Failed]] as const)("%s creates no wrong-scope pane and retry succeeds", async (code, phase) => {
    const demo = createDemoBackend({ validate: true });
    const session = (await demo.client.sessions.create({ title: "Retry" })).session;
    let fail = true;
    const client = { ...demo.client, sessions: { ...demo.client.sessions, get: async (input: { sessionId: string }) => { if (fail) throw new AgentError({ code, message: "fixture" }); return demo.client.sessions.get(input); } } } as AgentClient;
    const { nav } = owner(deadHost(client));
    await nav.request(`/sessions/${session.id}`);
    expect(nav.snapshot().phase).toBe(phase);
    expect(Object.keys(getLayout(GLOBAL_WORKSPACE).panes)).toHaveLength(0);
    fail = false; await nav.request(nav.snapshot().target, "replace", true);
    expect(nav.snapshot().phase).toBe(NavigationPhase.Ready);
  });
});

describe("a busy host", () => {
  const flaky = (demo: ReturnType<typeof createDemoBackend>, failures: number, health: { calls: number; answers: boolean }) => {
    let left = failures;
    return { ...demo.client,
      meta: { ...demo.client.meta, health: async () => { health.calls += 1; if (!health.answers) throw new AgentError({ code: "network_error", message: "host down" }); return demo.client.meta.health({}); } },
      sessions: { ...demo.client.sessions, get: async (input: { sessionId: string }) => { if (left > 0) { left -= 1; throw new AgentError({ code: "network_error", message: "slow" }); } return demo.client.sessions.get(input); } },
    } as AgentClient;
  };
  const open = async (failures: number, answers: boolean) => {
    const demo = createDemoBackend({ validate: true });
    const session = (await demo.client.sessions.create({ title: "Busy" })).session;
    const health = { calls: 0, answers };
    const { nav } = owner(flaky(demo, failures, health));
    const phases: string[] = [];
    nav.subscribe(() => phases.push(nav.snapshot().phase));
    return { nav, health, phases, target: `/sessions/${session.id}` };
  };
  test("lookups that fail while health answers wait quietly and end ready", async () => {
    const { nav, health, phases, target } = await open(2, true);
    await nav.request(target);
    await until(() => nav.snapshot().phase === NavigationPhase.Ready, "ready");
    expect(phases).not.toContain(NavigationPhase.Failed);
    expect(health.calls).toBe(2);
  });
  test("a host that does not answer health fails at once, and Retry works", async () => {
    const { nav, health, target } = await open(1, false);
    const logged = console.error; console.error = () => {};
    try { await nav.request(target); } finally { console.error = logged; }
    expect(nav.snapshot().phase).toBe(NavigationPhase.Failed);
    expect(health.calls).toBe(2);
    health.answers = true;
    nav.retry();
    await until(() => nav.snapshot().phase === NavigationPhase.Ready, "ready after retry");
    expect(nav.snapshot().phase).toBe(NavigationPhase.Ready);
  });
  test("a missing session never asks health", async () => {
    const demo = createDemoBackend({ validate: true });
    const health = { calls: 0, answers: true };
    const { nav } = owner(flaky(demo, 0, health));
    await nav.request("/sessions/nope");
    expect(nav.snapshot().phase).toBe(NavigationPhase.Missing);
    expect(health.calls).toBe(0);
  });
  test("stop during the quiet wait leaves the state stopped and no later request", async () => {
    const { nav, health, target } = await open(1000, true);
    Object.assign(navigationWait, { backoffMs: [30] });
    await nav.request(target);
    expect(nav.snapshot().phase).toBe(NavigationPhase.Resolving);
    nav.stop();
    const calls = health.calls;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(nav.snapshot().phase).toBe(NavigationPhase.Stopped);
    expect(health.calls).toBe(calls);
  });
  test("the ceiling ends the wait with the failure screen even while health answers", async () => {
    const { nav, target } = await open(1000, true);
    Object.assign(navigationWait, { ceilingMs: 40 });
    const logged = console.error; console.error = () => {};
    try { await nav.request(target); await until(() => nav.snapshot().phase === NavigationPhase.Failed, "failed"); } finally { console.error = logged; }
    expect(nav.snapshot().phase).toBe(NavigationPhase.Failed);
  });
});

describe("scope-resolved activation", () => {
  test("the subagents button lays them out as one grid beside the lead, once", async () => {
    const demo = createDemoBackend({ validate: true });
    const p = await demo.client.projects.create({ name: "Project" });
    const lead = (await demo.client.sessions.create({ title: "Lead", project: p.id, agent: "orchestrator" })).session;
    const kids = await Promise.all([1, 2, 3, 4].map(async (n) => (await demo.client.sessions.create({ title: `Kid ${n}`, project: p.id })).session.id));
    const { nav } = owner(demo.client);
    await nav.request(`/sessions/${lead.id}`);
    const scope = { ...projectScope(p.id), sessionId: lead.id };
    for (let press = 0; press < 2; press += 1) {
      await nav.request(sessionPaneRequestPath(scope, kids, SessionPlacement.Right, true)!);
      const doc = getLayout(scope);
      const chats = Object.values(doc.panes).filter((ref) => ref.kind === PaneKind.Chat).map((ref) => ref.sessionId);
      expect(chats).toEqual([lead.id, ...kids]);
      expect(groupsOf(doc.dock).filter((group) => group.tabs.some((id) => doc.panes[id]?.kind === PaneKind.Chat))).toHaveLength(5);
    }
    expect(Object.keys(getLayout(GLOBAL_WORKSPACE).panes)).toHaveLength(0);
    expect(nav.snapshot().target).toBe(panePath(scope, `chat:${kids[0]}`));
  });
  test("a missing subagent leaves the workspace open and places the children that still exist", async () => {
    const demo = createDemoBackend({ validate: true });
    const { session: lead } = await demo.client.sessions.create({ title: "Lead" });
    const { session: child } = await demo.client.sessions.create({ title: "Child" });
    const scope = { ...GLOBAL_WORKSPACE, sessionId: lead.id };
    const { nav } = owner(demo.client);
    await nav.request(sessionPath(scope, lead.id));
    await nav.request(sessionPaneRequestPath(scope, ["missing", child.id], SessionPlacement.Tab)!);
    expect(nav.snapshot()).toMatchObject({ phase: NavigationPhase.Ready, target: panePath(scope, `chat:${child.id}`) });
    expect(Object.keys(getLayout(scope).panes)).toEqual([`chat:${lead.id}`, `chat:${child.id}`]);
  });
  test("an old shared dock stays readable without importing its panes into the session dock", async () => {
    const demo = createDemoBackend({ validate: true });
    const project = await demo.client.projects.create({ name: "Project" });
    const { session } = await demo.client.sessions.create({ title: "Existing", project: project.id });
    updateLayout(GLOBAL_WORKSPACE, (doc) => openPane(openSessionPane(doc, session.id, { mode: "open-or-activate" }), "browser", { kind: PaneKind.Browser }));
    const { nav } = owner(demo.client);
    await nav.request(`/sessions/${session.id}`);
    const sessionDock = getLayout({ ...projectScope(project.id), sessionId: session.id });
    expect(Object.keys(sessionDock.panes)).toEqual([`chat:${session.id}`, projectTasksPaneId(project.id)]);
    expect(sessionDock.active).toBe(`chat:${session.id}`);
    expect(Object.keys(getLayout(GLOBAL_WORKSPACE).panes)).toEqual([`chat:${session.id}`, "browser"]);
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
    const a = (await demo.client.sessions.create({ title: "Moved", project: p.id, agent: "orchestrator" })).session;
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
    const a = (await demo.client.sessions.create({ title: "A", project: p.id, agent: "orchestrator" })).session;
    const b = (await demo.client.sessions.create({ title: "B", project: q.id, agent: "orchestrator" })).session;
    const loose = (await demo.client.sessions.create({ title: "Loose" })).session;
    const { nav } = owner(demo.client);
    for (const id of [a.id, b.id, loose.id]) await nav.request(`/sessions/${id}`);
    for (const [scope, id] of [[projectScope(p.id), a.id], [projectScope(q.id), b.id], [GLOBAL_WORKSPACE, loose.id]] as const) {
      expect(Object.values(getLayout({ ...scope, sessionId: id }).panes).map((ref) => ref.sessionId)).toEqual([id]);
    }
    await nav.request("/projects"); expect(nav.snapshot().phase === "ready" && nav.snapshot()).toMatchObject({ route: { kind: "projects" } });
  });
  test.each(["chats", "projects"])("%s restores each session's dock and focused pane after switching and reloading", async (domain) => {
    const demo = createDemoBackend({ validate: true });
    const project = domain === "projects" ? await demo.client.projects.create({ name: "One" }) : null;
    const scope = project === null ? GLOBAL_WORKSPACE : projectScope(project.id);
    const input = project === null ? {} : { project: project.id };
    const { session: a } = await demo.client.sessions.create({ ...input, title: "A" });
    const { session: b } = await demo.client.sessions.create({ ...input, title: "B" });
    const { session: child } = await demo.client.sessions.create({ ...input, title: "Child" });
    const { nav, history } = owner(demo.client);
    const aScope = { ...scope, sessionId: a.id };
    const tasks = project === null ? [] : [projectTasksPaneId(project.id)];
    await nav.request(sessionPath(scope, a.id));
    await nav.request(sessionPaneRequestPath(aScope, [child.id], SessionPlacement.Tab)!);
    const childAddress = panePath(aScope, `chat:${child.id}`);
    expect(nav.snapshot().target).toBe(childAddress);
    await nav.request(sessionPath(scope, b.id));
    expect(Object.keys(getLayout({ ...scope, sessionId: b.id }).panes).sort()).toEqual([`chat:${b.id}`, ...tasks].sort());
    flushLayouts();
    resetLayouts();
    await nav.request(sessionPath(scope, a.id));
    expect(history.at(-1)).toEqual({ path: childAddress, replace: false });
    expect(Object.keys(getLayout(aScope).panes).sort()).toEqual([`chat:${a.id}`, `chat:${child.id}`, ...tasks].sort());
    await nav.request(sessionPath(scope, a.id), "observed");
    expect(getLayout(aScope).active).toBe(`chat:${a.id}`);
    await nav.request(childAddress, "observed");
    expect(getLayout(aScope).active).toBe(`chat:${child.id}`);
  });
  test.each([
    ["open", true],
    ["archived", false],
    ["deleted", false],
  ] as const)("switching to a project whose last session is %s reopens it: %s", async (fate, reopens) => {
    const demo = createDemoBackend({ validate: true });
    const p = await demo.client.projects.create({ name: "One" });
    const q = await demo.client.projects.create({ name: "Two" });
    const { session } = await demo.client.sessions.create({ title: "Last", project: p.id });
    const { nav, queries } = owner(demo.client);
    await nav.request(sessionPath(projectScope(p.id), session.id));
    await nav.request(workspacePath(projectScope(q.id)));
    if (fate === "archived") await demo.client.sessions.update({ sessionId: session.id, state: "closed" });
    if (fate === "deleted") await demo.client.sessions.delete({ sessionId: session.id });
    queries.clear();
    await nav.request(workspacePath(projectScope(p.id)));
    await until(() => nav.snapshot().phase === NavigationPhase.Ready, "the project");
    expect(nav.snapshot().target === sessionPath(projectScope(p.id), session.id)).toBe(reopens);
    expect(nav.snapshot().target).toStartWith(workspacePath(projectScope(p.id)));
  });
  test("a draft address for a deleted project goes to the project list", async () => {
    const demo = createDemoBackend({ validate: true });
    const project = await demo.client.projects.create({ name: "Deleted" });
    await demo.client.projects.remove({ projectId: project.id });
    const scope = projectScope(project.id);
    const { nav } = owner(demo.client);
    await nav.request(newSessionPath(scope));
    await until(() => nav.snapshot().target === "/projects", "the project list");
    expect(nav.snapshot()).toMatchObject({ phase: NavigationPhase.Ready, target: "/projects" });
  });
  test("a completed draft opens its own dock and removes the draft from the landing dock", async () => {
    const demo = createDemoBackend({ validate: true });
    const { nav } = owner(demo.client);
    await nav.request(newSessionPath(GLOBAL_WORKSPACE));
    const draft = draftPaneOf(getLayout(GLOBAL_WORKSPACE))!;
    const { session } = await demo.client.sessions.create({ title: "From draft" });
    await nav.request(`/sessions/${session.id}?from_draft=${encodeURIComponent(draft)}`);
    expect(draftPaneOf(getLayout(GLOBAL_WORKSPACE))).toBeUndefined();
    expect(Object.keys(getLayout({ ...GLOBAL_WORKSPACE, sessionId: session.id }).panes)).toEqual([`chat:${session.id}`]);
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
