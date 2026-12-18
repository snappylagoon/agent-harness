import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { AgentClient } from "@agent-harness/client-sdk";
import { createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { Axis, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { SessionActivation, activateSession, defaultLayout, focusPane, groupOfPane, groupsOf, mergeLibraryLayout, openPane, openSessionPane, sessionPaneOf, splitActive } from "@agent-harness/app/features/layout/Layout";
import type { LayoutDoc } from "@agent-harness/app/features/layout/Layout";
import { getLayout, resetLayouts, setLayout, updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { syncDock } from "@agent-harness/app/features/layout/PaneHost";
import { openGrid } from "@agent-harness/app/features/layout/SplitGrid";
import { createWorkspaceNavigation } from "@agent-harness/app/features/navigation/Controller";
import { GLOBAL_WORKSPACE, sessionPath } from "@agent-harness/app/features/navigation/Routes";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";

// A click on a session whose tab is open focuses that tab at once: no host answer is awaited, no second tab is opened, and a late answer never moves the focus.

const scope = GLOBAL_WORKSPACE;
const chat = (doc: LayoutDoc, id: string, title = id): LayoutDoc => openSessionPane(doc, id, { mode: "open-or-activate", title });
const tabs = (...ids: string[]): LayoutDoc => ids.reduce((doc, id) => chat(doc, id), defaultLayout(scope));
const split = (doc: LayoutDoc, id: string): LayoutDoc => splitActive(doc, Axis.Row, `chat:${id}`, { kind: PaneKind.Chat, sessionId: id });
const sessionOfActive = (doc: LayoutDoc): string | undefined => (doc.active === null ? undefined : doc.panes[doc.active]?.sessionId);

const stops: (() => void)[] = [];
beforeEach(() => { resetPluginState(); resetLayouts(); });
afterEach(() => { stops.splice(0).forEach((stop) => stop()); resetLayouts(); });

describe("activateSession", () => {
  const many = tabs(...Array.from({ length: 12 }, (_, at) => `t${at}`));
  const twoGroups = focusPane(split(tabs("a", "b"), "c"), "chat:a");
  const grid = openGrid(tabs("a"), ["g1", "g2", "g3", "g4"].map((sessionId) => ({ sessionId, title: sessionId }))).doc;
  test.each([
    ["the tab of the active pane", tabs("a", "b"), "a", SessionActivation.Focused, 2],
    ["the active tab already", tabs("a", "b"), "b", SessionActivation.AlreadyActive, 2],
    ["a tab in another pane of a split", twoGroups, "c", SessionActivation.Focused, 3],
    ["a hidden tab of another pane of a split", focusPane(twoGroups, "chat:c"), "b", SessionActivation.Focused, 3],
    ["a tab in a grid cell", focusPane(grid, "chat:a"), "g3", SessionActivation.Focused, 5],
    ["the first of many tabs (the overflow list)", many, "t0", SessionActivation.Focused, 12],
    ["no tab: one is opened", tabs("a", "b"), "z", SessionActivation.Opened, 3],
  ] as const)("%s", (_name, doc, session, outcome, count) => {
    const result = activateSession(doc, session);
    expect(result.outcome).toBe(outcome);
    expect(sessionOfActive(result.doc)).toBe(session);
    expect(Object.keys(result.doc.panes)).toHaveLength(count);
    const pane = result.doc.active!;
    expect(groupOfPane(result.doc, pane)?.active).toBe(pane);
  });

  test("two panes of one session: the most recently used one wins", () => {
    const twice = openPane(split(tabs("a"), "b"), "chat:a:2", { kind: PaneKind.Chat, sessionId: "a" });
    expect(sessionPaneOf(twice, "a")).toBe("chat:a:2");
    expect(sessionPaneOf(focusPane(twice, "chat:b"), "a")).toBe("chat:a");
    expect(sessionPaneOf(focusPane(twice, "chat:a"), "a")).toBe("chat:a");
    const shownFirst = focusPane(focusPane(twice, "chat:a:2"), "chat:b");
    expect(sessionPaneOf(shownFirst, "a")).toBe("chat:a");
  });
});

describe("the library and the store", () => {
  test.each([
    ["the store moved on: its focus is kept", true, "chat:b"],
    ["the store did not move: the library snapshot is taken", false, "chat:a"],
  ] as const)("a library report: %s", (_name, moved, active) => {
    const rendered = focusPane(tabs("a", "b"), "chat:a");
    const snapshot = { ...rendered };
    const current = moved ? focusPane(rendered, "chat:b") : rendered;
    expect(mergeLibraryLayout(current, rendered, snapshot).active).toBe(active);
    expect(groupsOf(mergeLibraryLayout(current, rendered, snapshot).dock)[0]?.active).toBe(active);
  });
  test("a store that has other panes than the report wins whole", () => {
    const rendered = tabs("a");
    const current = chat(rendered, "b");
    expect(mergeLibraryLayout(current, rendered, rendered)).toBe(current);
  });
  test.each([
    ["the focused panel differs", "chat:b", "chat:b"],
    ["the shown tab of the group differs", "chat:a", "chat:b"],
  ] as const)("syncDock calls setActive when %s", (_name, activePanel, groupPanel) => {
    const doc = focusPane(tabs("a", "b"), "chat:a");
    const calls: string[] = [];
    const panel = (id: string) => ({ id, group: { id: "g", activePanel: { id: groupPanel } }, api: { setActive: () => calls.push(id) } });
    const api = { panels: [panel("chat:a"), panel("chat:b")], activePanel: { id: activePanel === "chat:a" ? "chat:a" : "chat:b" }, hasMaximizedGroup: () => false, getPanel: (id: string) => panel(id), toJSON: () => ({}), fromJSON: () => undefined };
    syncDock(api as never, doc);
    expect(calls).toEqual(["chat:a"]);
  });
});

describe("a click on a row whose tab is open", () => {
  /** Two open tabs in the global layout; the host answers through `gate` once it is released (never, when the test does not release it). */
  async function world() {
    const demo = createDemoBackend({ validate: true });
    const ids = await Promise.all(["A", "B", "C"].map(async (title) => (await demo.client.sessions.create({ title })).session.id));
    const [a, b, c] = ids as [string, string, string];
    setLayout(scope, tabs(a, b));
    const host = { hang: false, release: () => undefined as void, gets: 0 };
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    host.release = open;
    const client = { ...demo.client, sessions: { ...demo.client.sessions, get: async (input: { sessionId: string }) => { host.gets += 1; if (host.hang) await gate; return demo.client.sessions.get(input); } } } as AgentClient;
    const queries = createQueryClient();
    const commits: string[] = [];
    const nav = createWorkspaceNavigation(client, queries, (path) => commits.push(path));
    stops.push(() => { host.release(); nav.stop(); queries.clear(); });
    await nav.request(sessionPath(scope, b));
    queries.clear();
    return { nav, queries, host, a, b, c, commits };
  }

  test("the tab is focused and the route follows before the host answers", async () => {
    const { nav, host, a, b } = await world();
    host.hang = true;
    expect(sessionOfActive(getLayout(scope))).toBe(b);
    void nav.request(`/sessions/${a}`);
    expect(sessionOfActive(getLayout(scope))).toBe(a);
    expect(nav.snapshot()).toMatchObject({ phase: "ready", target: sessionPath(scope, a) });
    expect(Object.keys(getLayout(scope).panes)).toHaveLength(2);
  });

  test("a second click supersedes the first: the late answer of a missing tab opens nothing", async () => {
    const { nav, host, a, c, commits } = await world();
    host.hang = true;
    const first = nav.request(`/sessions/${c}`);
    await nav.request(`/sessions/${a}`);
    host.release();
    await first;
    expect(sessionOfActive(getLayout(scope))).toBe(a);
    expect(Object.keys(getLayout(scope).panes)).toHaveLength(2);
    expect(commits.at(-1)).toBe(sessionPath(scope, a));
  });

  test("a tab the person focuses while a lookup runs wins over the lookup", async () => {
    const { nav, host, a, b, c } = await world();
    host.hang = true;
    const pending = nav.request(`/sessions/${c}`);
    updateLayout(scope, (doc) => focusPane(doc, `chat:${a}`));
    host.release();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sessionOfActive(getLayout(scope))).toBe(a);
    expect(nav.snapshot().target).toBe(sessionPath(scope, a));
    expect(getLayout(scope).panes[`chat:${b}`]).toBeDefined();
    expect(Object.keys(getLayout(scope).panes)).toHaveLength(2);
  });

  test("a background refresh does not take the focus back", async () => {
    const { nav, host, a, b } = await world();
    const target = nav.snapshot().target;
    host.hang = true;
    const refresh = nav.request(target, "replace", true);
    updateLayout(scope, (doc) => focusPane(doc, `chat:${a}`));
    host.release();
    await refresh;
    expect(sessionOfActive(getLayout(scope))).toBe(a);
    expect(nav.snapshot().target).toBe(sessionPath(scope, a));
    expect(getLayout(scope).panes[`chat:${b}`]).toBeDefined();
  });

  test("the lookup that follows the fast path costs one session read, and never moves focus", async () => {
    const { nav, host, a, b } = await world();
    const before = host.gets;
    await nav.request(`/sessions/${a}`);
    updateLayout(scope, (doc) => focusPane(doc, `chat:${b}`));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(host.gets - before).toBe(1);
    expect(sessionOfActive(getLayout(scope))).toBe(b);
  });
});
