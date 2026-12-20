import { afterEach, describe, expect, test } from "bun:test";
import { AgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { createQueryClient, keys } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { getLayout, resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { createWorkspaceNavigation } from "@agent-harness/app/features/navigation/Controller";
import { NavigationPhase } from "@agent-harness/app/features/navigation/State";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { prefetchNewSession } from "@agent-harness/app/screens/sessions/Warmup";
import { counting, until } from "./CountingClient";


const stops: (() => void)[] = [];
afterEach(() => { stops.splice(0).forEach((stop) => stop()); resetLayouts(); resetPluginState(); });

const never = new Promise<never>(() => undefined);
function owner(client: AgentClient) {
  const history: string[] = [];
  const queries = createQueryClient();
  const nav = createWorkspaceNavigation(client, queries, (path) => history.push(path));
  stops.push(() => { nav.stop(); queries.clear(); });
  return { nav, history, queries };
}
const slowProjects = (client: AgentClient): AgentClient => new Proxy(client as object, {
  get(target, key) {
    const value = Reflect.get(target, key) as unknown;
    return key === "projects" ? new Proxy(value as object, { get: (inner, name) => name === "get" || name === "orchestrator" ? (name === "get" ? () => never : { ensure: () => never }) : Reflect.get(inner, name) }) : value;
  },
}) as AgentClient;

describe("the landing commits before the project is resolved", () => {
  test.each([
    { name: "a project scope, the host slow", path: (id: string) => `/projects/${id}/new` },
    { name: "the chats scope", path: () => "/chats/new" },
  ])("$name", async ({ path }) => {
    const demo = createDemoBackend({ validate: true });
    const project = await demo.client.projects.create({ name: "Shop" });
    const { nav, history } = owner(slowProjects(demo.client));
    await nav.request(path(project.id));
    expect(history).toEqual([path(project.id)]);
    expect(nav.snapshot().phase).toBe(NavigationPhase.Ready);
  });

  test("the orchestrator is ensured once, in the background, and the project that is gone sends the person to the list", async () => {
    const demo = createDemoBackend({ validate: true });
    const project = await demo.client.projects.create({ name: "Shop" });
    const counts = new Map<string, number>();
    const { nav, history } = owner(counting(demo.client, counts));
    await nav.request(`/projects/${project.id}/new`);
    const scope = { kind: LayoutScopeKind.Project, id: project.id } as const;
    await until(() => getLayout(scope).projectSetup !== undefined, "the orchestrator setup");
    expect(Object.values(getLayout(scope).panes).filter((pane) => pane.kind === PaneKind.Chat).map((pane) => pane.sessionId)).toEqual([undefined]);
    expect(nav.snapshot().target).toBe(`/projects/${project.id}/new`);
    await nav.request(`/projects/${project.id}`);
    expect(getLayout(scope).panes[`chat:${getLayout(scope).projectSetup!.sessionId}`]?.kind).toBe(PaneKind.Chat);
    expect(counts.get("projects.orchestrator.ensure")).toBe(1);
    const gone = createDemoBackend({ validate: true });
    const lost = owner({ ...gone.client, projects: { ...gone.client.projects, get: () => Promise.reject(new AgentError({ code: "project_not_found", message: "gone", status: 404 })) } } as AgentClient);
    await lost.nav.request("/projects/nope/new");
    await until(() => lost.history.includes("/projects"), "the project list");
    expect(history[0]).toBe(`/projects/${project.id}/new`);
  });
});

describe("the warm-up", () => {
  test.each([
    { scope: "chats", project: null, calls: ["models.list", "skills.list", "sessions.list", "workspace.folders.list"] },
    { scope: "a project", project: "p1", calls: ["models.list", "skills.list", "sessions.list", "projects.get", "projects.repos.list", "projects.workspaces.list"] },
  ])("prefetches the queries of the landing in $scope, once while they are fresh", async ({ project, calls }) => {
    const demo = createDemoBackend({ validate: false });
    const created = project === null ? null : (await demo.client.projects.create({ name: "Shop" })).id;
    const counts = new Map<string, number>();
    const queries = createQueryClient();
    stops.push(() => queries.clear());
    const client = counting(demo.client, counts);
    prefetchNewSession(client, queries, created);
    await until(() => calls.every((name) => counts.has(name)), "the prefetch");
    prefetchNewSession(client, queries, created);
    await new Promise((done) => setTimeout(done, 50));
    expect(Object.fromEntries(calls.map((name) => [name, counts.get(name)]))).toEqual(Object.fromEntries(calls.map((name) => [name, 1])));
    expect(queries.getQueryData(keys.models)).toBeDefined();
  });

  test("Last used asks for one small page", async () => {
    const demo = createDemoBackend({ validate: false });
    for (let index = 0; index < 12; index += 1) await demo.client.sessions.create({ title: `S${index}` });
    const seen: unknown[] = [];
    const list = demo.client.sessions.list.bind(demo.client.sessions);
    const client = { ...demo.client, sessions: { ...demo.client.sessions, list: (params: unknown, options?: unknown) => { seen.push(params); return (list as (a: unknown, b: unknown) => unknown)(params, options); } } } as unknown as AgentClient;
    const queries = createQueryClient();
    stops.push(() => queries.clear());
    prefetchNewSession(client, queries, null);
    await until(() => seen.length > 0, "the recent read");
    expect(seen).toEqual([{ noProject: true, topLevel: true, limit: 7 }]);
  });
});
