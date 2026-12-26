import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";

import { Axis, Direction, LAYOUT_MAX_CHARS, LayoutScopeKind, MAX_CHAT_PANES, PaneKind, layoutKey } from "@agent-harness/app/features/layout/Constants";
import {
  chatPanesToSuspend,
  closePane,
  closeTab,
  reopenClosedTab,
  defaultLayout,
  fileTabTitle,
  filePaneId,
  gitDiffPaneId,
  openGitDiff,
  focusDirection,
  focusPane,
  groupsOf,
  moveToGroup,
  newBrowserPaneId,
  newChangesPaneId,
  normalize,
  openChangesPane,
  openTurnDiffPane,
  openFilePane,
  openTranscriptFilePane,
  openPane,
  openPluginPane,
  openSessionPane,
  openTerminalPane,
  parseLayout,
  pluginPaneId,
  setPaneUrl,
  sessionOfFocusedPane,
  splitActive,
  terminalPaneId,
  toggleMaximize,
  updatePaneRef,
} from "@agent-harness/app/features/layout/Layout";
import type { DockTree, LayoutDoc, PaneRef } from "@agent-harness/app/features/layout/Layout";
import { paneIsReadOnly } from "@agent-harness/app/features/layout/PaneContext";
import { closeSessionPanes, flushLayouts, getLayout, installLayoutFlush, resetLayouts, setLayout, updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { reconcileProjectTasks } from "@agent-harness/app/features/layout/ProjectTasks";


const scope = { kind: LayoutScopeKind.Project, id: "p1" } as const;
const chat = (sessionId: string): PaneRef => ({ kind: PaneKind.Chat, sessionId });
const group = (id: string, tabs: string[], active: string | null = tabs[0] ?? null): DockTree => ({ type: "group", id, tabs, active });
const doc = (dock: DockTree, ids: string[], active: string | null = null): LayoutDoc => ({
  v: 1,
  scope,
  dock,
  panes: Object.fromEntries(ids.map((id) => [id, chat(`s-${id}`)])),
  active,
});
const tabsOf = (layout: LayoutDoc): string[][] => groupsOf(layout.dock).map((one) => [...one.tabs]);

describe("the actions", () => {
  const two = doc({ type: "split", direction: Axis.Row, sizes: [0.5, 0.5], children: [group("g1", ["a", "b"]), group("g2", ["c"])] }, ["a", "b", "c"], "a");

  test("openPane adds to the active group and focuses; an existing pane is only focused", () => {
    const opened = openPane(two, "d", chat("s-d"));
    expect(tabsOf(opened)).toEqual([["a", "b", "d"], ["c"]]);
    expect(opened.active).toBe("d");
    const again = openPane(opened, "c", chat("other"));
    expect(tabsOf(again)).toEqual([["a", "b", "d"], ["c"]]);
    expect([again.active, again.panes.c?.sessionId]).toEqual(["c", "s-c"]);
  });

  test.each([
    ["a pane that was not active", "a", "b", "a"],
    ["the active pane: the one before it", "b", "b", "a"],
  ])("closePane, %s", (_name, active, closed, nextActive) => {
    const closedDoc = closePane({ ...two, active }, closed);
    expect(closedDoc.panes[closed]).toBeUndefined();
    expect(closedDoc.active).toBe(nextActive);
  });

  test("closing the last pane of a group removes the group and collapses the split", () => {
    const closedDoc = closePane(two, "c");
    expect(closedDoc.dock).toEqual(group("g1", ["a", "b"]));
  });

  test("moveToGroup moves, focuses and drops the group it emptied", () => {
    expect(tabsOf(moveToGroup(two, "b", "g2"))).toEqual([["a"], ["c", "b"]]);
    expect(moveToGroup(two, "b", "g2").active).toBe("b");
    expect(moveToGroup(two, "c", "g1").dock.type).toBe("group");
    expect(moveToGroup(two, "a", "none")).toBe(two);
  });

  test.each([
    ["row beside a row split: a sibling", Axis.Row, 3, Axis.Row],
    ["column inside a row split: a nested split", Axis.Column, 2, Axis.Row],
  ])("splitActive, %s", (_name, axis, children, top) => {
    const split = splitActive(two, axis, "d", chat("s-d"));
    expect(split.dock.type === "split" && [split.dock.children.length, split.dock.direction]).toEqual([children, top]);
    expect(split.active).toBe("d");
    expect(split.dock.type === "split" && split.dock.sizes.reduce((sum, size) => sum + size, 0)).toBeCloseTo(1);
  });

  test("splitActive on the default layout makes a split of two groups with distinct ids", () => {
    const one = openPane(defaultLayout(scope), "a", chat("s-a"));
    const split = splitActive(one, Axis.Column, "b", chat("s-b"));
    expect(groupsOf(split.dock).map((one2) => one2.id)).toEqual(["g1", "g2"]);
  });

  const grid = doc(
    {
      type: "split",
      direction: Axis.Row,
      sizes: [0.5, 0.5],
      children: [group("g1", ["a"]), { type: "split", direction: Axis.Column, sizes: [0.5, 0.5], children: [group("g2", ["b"]), group("g3", ["c"])] }],
    },
    ["a", "b", "c"],
    "a",
  );
  test.each([
    ["right from a: the first of the right column", "a", Direction.Right, "b"],
    ["down from b", "b", Direction.Down, "c"],
    ["left from c", "c", Direction.Left, "a"],
    ["up from b: an edge, no change", "b", Direction.Up, "b"],
    ["left from a: an edge, no change", "a", Direction.Left, "a"],
  ])("focusDirection, %s", (_name, from, direction, expected) => {
    expect(focusDirection({ ...grid, active: from }, direction).active).toBe(expected);
  });

  test.each([
    ["nothing maximised: the pane", null, "a", "a"],
    ["the same pane: back to none", "a", "a", null],
    ["another pane: that one", "a", "b", "b"],
    ["no pane focused: none", "a", null, null],
  ])("toggleMaximize, %s", (_name, current, id, expected) => {
    expect(toggleMaximize(current, id)).toBe(expected);
  });
});

describe("normalize", () => {
  test("a pane whose session is gone is dropped, and with it its empty group", () => {
    const layout = doc({ type: "split", direction: Axis.Row, sizes: [0.5, 0.5], children: [group("g1", ["a"]), group("g2", ["b"])] }, ["a", "b"], "b");
    const result = normalize(layout, (sessionId) => sessionId !== "s-b");
    expect(result.panes).toEqual({ a: chat("s-a") });
    expect(result.dock).toEqual(group("g1", ["a"]));
    expect(result.active).toBe("a");
  });

  test("an empty root group stays as the default shape", () => {
    expect(normalize(doc(group("g1", []), []))).toEqual(defaultLayout(scope));
  });

  test("a pane in no group is dropped, a pane listed twice is kept once, an unknown tab is ignored", () => {
    const result = normalize(doc(group("g1", ["a", "a", "zzz"]), ["a", "orphan"]));
    expect(result.panes).toEqual({ a: chat("s-a") });
    expect(tabsOf(result)).toEqual([["a"]]);
  });

  test.each([
    ["wrong count", [1]],
    ["zero", [0, 1]],
    ["not finite", [Number.NaN, 1]],
  ])("sizes that are %s are reset to equal", (_name, sizes) => {
    const layout = doc({ type: "split", direction: Axis.Row, sizes, children: [group("g1", ["a"]), group("g2", ["b"])] }, ["a", "b"]);
    expect(normalize(layout).dock).toMatchObject({ sizes: [0.5, 0.5] });
  });

  test("valid sizes are kept, scaled to sum 1", () => {
    const layout = doc({ type: "split", direction: Axis.Row, sizes: [1, 3], children: [group("g1", ["a"]), group("g2", ["b"])] }, ["a", "b"]);
    expect(normalize(layout).dock).toMatchObject({ sizes: [0.25, 0.75] });
  });

  test("a split with one child collapses to it, however deep", () => {
    const inner: DockTree = { type: "split", direction: Axis.Column, sizes: [1], children: [group("g1", ["a"])] };
    expect(normalize(doc({ type: "split", direction: Axis.Row, sizes: [1], children: [inner] }, ["a"])).dock).toEqual(group("g1", ["a"]));
  });

  test.each([
    ["the group's active is not a tab: the first tab", { ...group("g1", ["a", "b"]), active: "zzz" }, null, "a"],
    ["the doc's active is not a pane: the group's shown one", group("g1", ["a", "b"], "b"), "zzz", "b"],
  ])("a bad active: %s", (_name, dock, active, expected) => {
    expect(normalize(doc(dock, ["a", "b"], active)).active).toBe(expected);
  });
});

describe("restoring", () => {
  test.each([
    ["null", null],
    ["a string", "{not json"],
    ["an unknown version", { v: 2, scope, dock: group("g1", []), panes: {}, active: null }],
    ["a dock of the wrong shape", { v: 1, dock: { type: "tabs" }, panes: {}, active: null }],
    ["a pane of an unknown kind", { v: 1, dock: group("g1", ["a"]), panes: { a: { kind: "spaceship" } }, active: "a" }],
    ["a split with bad children", { v: 1, dock: { type: "split", direction: "diagonal", sizes: [], children: [] }, panes: {}, active: null }],
  ])("%s gives the default and does not throw", (_name, raw) => {
    expect(parseLayout(raw, scope)).toEqual(defaultLayout(scope));
  });

  test("a valid saved doc is read and normalized", () => {
    const saved = { v: 1, dock: group("g1", ["a", "gone"]), panes: { a: chat("s-a"), gone: chat("s-gone") }, active: "gone" };
    const result = parseLayout(saved, scope, (sessionId) => sessionId !== "s-gone");
    expect([tabsOf(result), result.active]).toEqual([[["a"]], "a"]);
  });
});

describe("the persisted store", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const store: Record<string, string> = {};
  beforeAll(() => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { localStorage: { getItem: (key: string) => store[key] ?? null, setItem: (key: string, value: string) => void (store[key] = value), removeItem: (key: string) => void delete store[key] } },
    });
  });
  afterAll(() => {
    if (original === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", original);
    }
  });
  afterEach(() => resetLayouts());
  const savedKey = (id: string): string => `agh.plugin.app.${layoutKey(LayoutScopeKind.Project, id)}`;
  const own = (id: string) => ({ kind: LayoutScopeKind.Project, id }) as const;

  test("the key is dock.global or dock.project.<id>", () => {
    expect([layoutKey(LayoutScopeKind.Global, ""), layoutKey(LayoutScopeKind.Project, "p9")]).toEqual(["dock.global", "dock.project.p9"]);
  });

  test("domain-only and session layouts persist independently, even when session IDs match", () => {
    const domain = { kind: LayoutScopeKind.Domain, id: "review" } as const;
    const project = { kind: LayoutScopeKind.Project, id: "review", sessionId: "shared" } as const;
    for (const [scope, id] of [[domain, "landing"], [{ ...domain, sessionId: "shared" }, "session"], [project, "project-session"]] as const) {
      updateLayout(scope, (doc) => openPane(doc, id, { kind: PaneKind.Browser }));
    }
    flushLayouts();
    resetLayouts();
    expect(Object.keys(getLayout(domain).panes)).toEqual(["landing"]);
    expect(getLayout({ ...domain, sessionId: "shared" }).active).toBe("session");
    expect(getLayout(project).active).toBe("project-session");
  });

  test("a change is written after the wait (or on flush), and comes back after a reset", () => {
    const mine = own("round");
    updateLayout(mine, (current) => splitActive(openPane(current, "a", chat("s-a")), Axis.Row, "b", chat("s-b")));
    expect(store[savedKey("round")]).toBeUndefined();
    flushLayouts();
    expect(store[savedKey("round")]).toBeDefined();
    const before = getLayout(mine);
    resetLayouts();
    expect(getLayout(mine)).toEqual({ ...before, active: groupsOf(before.dock).find((group) => group.active !== null)?.active ?? null });
    expect(getLayout(mine)).toBe(getLayout(mine));
  });

  test("closed tab history reaches local storage immediately and survives a reload in its own scope", () => {
    const mine = own("closed-tabs");
    updateLayout(mine, (current) => closeTab(openPane(current, "a", chat("s-a")), "a"));
    expect(JSON.parse(store[savedKey("closed-tabs")]!).closedTabs).toHaveLength(1);
    resetLayouts();
    updateLayout(mine, reopenClosedTab);
    expect(getLayout(mine).active).toBe("a");
    expect(getLayout(own("another-scope")).closedTabs).toBeUndefined();
  });

  test("archiving a previously closed session removes it from reopen history", () => {
    const mine = own("archived-history");
    updateLayout(mine, (current) => closeTab(openPane(current, "a", chat("archived")), "a"));
    closeSessionPanes("archived");
    const current = getLayout(mine);
    expect(reopenClosedTab(current)).toBe(current);
  });

  test.each([
    ["corrupt JSON", "{not json"],
    ["an unknown version", JSON.stringify({ v: 99, dock: group("g1", []), panes: {}, active: null })],
  ])("%s in storage gives the default", (_name, text) => {
    const id = `bad-${text.length}`;
    store[savedKey(id)] = text;
    expect(getLayout(own(id))).toEqual(reconcileProjectTasks(defaultLayout(own(id))));
  });

  test.each([
    ["pagehide", "window", "pagehide", "visible", true],
    ["beforeunload", "window", "beforeunload", "visible", true],
    ["the page turning hidden", "document", "visibilitychange", "hidden", true],
    ["the page turning visible", "document", "visibilitychange", "visible", false],
  ] as const)("%s writes the waiting change at once and not the timer's wait (flush on close)", (_name, target, event, visibility, written) => {
    const listeners: Record<string, Record<string, () => void>> = { window: {}, document: {} };
    const fake = (where: string) => ({
      addEventListener: (type: string, listener: () => void) => void (listeners[where]![type] = listener),
      removeEventListener: (type: string) => void delete listeners[where]![type],
    });
    const remove = installLayoutFlush(fake("window"), { ...fake("document"), visibilityState: visibility });
    const mine = own(`close-${event}-${visibility}`);
    updateLayout(mine, (current) => openPane(current, "a", chat("s-a")));
    expect(store[savedKey(mine.id)]).toBeUndefined();
    listeners[target]![event]!();
    expect(store[savedKey(mine.id)] !== undefined).toBe(written);
    remove();
    expect(listeners).toEqual({ window: {}, document: {} });
  });

  test("a doc over the size cap is kept in memory and not written", () => {
    const mine = own("big");
    setLayout(mine, openPane(defaultLayout(mine), "a", { kind: PaneKind.Browser, url: "x".repeat(LAYOUT_MAX_CHARS) }));
    flushLayouts();
    expect(store[savedKey("big")]).toBeUndefined();
    expect(getLayout(mine).panes.a).toBeDefined();
  });

});

describe("chat panes and sessions", () => {
  const withSessions = (sessions: Record<string, string>, active: string | null): LayoutDoc => ({
    ...doc(group("g1", Object.keys(sessions), active), Object.keys(sessions), active),
    panes: Object.fromEntries(Object.entries(sessions).map(([id, sessionId]) => [id, chat(sessionId)])),
  });
  const base = withSessions({ a: "s1", b: "s2" }, "a");

  test.each([
    ["an open session is focused", "s2", "focus-or-replace", [["a", "b"]], "b", { a: "s1", b: "s2" }],
    ["a new session replaces the focused chat pane", "s3", "focus-or-replace", [["a", "b"]], "a", { a: "s3", b: "s2" }],
    ["beside splits to the right and opens a new pane", "s3", "beside", [["a", "b"], ["chat:s3"]], "chat:s3", { a: "s1", b: "s2", "chat:s3": "s3" }],
    ["beside on an open session opens a second pane of it", "s1", "beside", [["a", "b"], ["chat:s1"]], "chat:s1", { a: "s1", b: "s2", "chat:s1": "s1" }],
  ] as const)("openSessionPane: %s", (_name, session, mode, tabs, active, sessions) => {
    const opened = openSessionPane(base, session, { mode });
    expect([tabsOf(opened), opened.active]).toEqual([tabs.map((tab) => [...tab]), active]);
    expect(Object.fromEntries(Object.entries(opened.panes).map(([id, ref]) => [id, ref.sessionId]))).toEqual(sessions);
  });

  test("openSessionPane opens a separate pane even beyond the live render budget", () => {
    expect(tabsOf(openSessionPane(defaultLayout(scope), "s1", { mode: "focus-or-replace" }))).toEqual([["chat:s1"]]);
    const ids = Array.from({ length: MAX_CHAT_PANES }, (_, at) => `p${at}`);
    const full = withSessions(Object.fromEntries(ids.map((id) => [id, `s-${id}`])), "p0");
    expect(openSessionPane(full, "new", { mode: "beside" }).panes["chat:new"]?.sessionId).toBe("new");
  });

  test("chatPanesToSuspend lists the oldest hidden chat panes past the cap, and nothing below it", () => {
    const ids = Array.from({ length: MAX_CHAT_PANES + 2 }, (_, at) => `p${at}`);
    const many = withSessions(Object.fromEntries(ids.map((id) => [id, `s-${id}`])), "p9");
    expect(chatPanesToSuspend(many, ["p1", "p2", "p3", "p9"])).toEqual(["p1", "p2"]);
    expect(chatPanesToSuspend(many, [])).toEqual(["p0", "p1"]);
    expect(chatPanesToSuspend(base, ["a", "b"])).toEqual([]);
  });

  test("sessionOfFocusedPane is the session of the focused pane, else null", () => {
    expect([sessionOfFocusedPane(base), sessionOfFocusedPane(defaultLayout(scope))]).toEqual(["s1", null]);
  });

  test.each([
    ["the focused pane of the session is enabled", "b", "a", true],
    ["the focused pane is not read-only", "b", "b", false],
    ["none focused: the first one is enabled", "x", "a", false],
    ["none focused: the later one is read-only", "x", "b", true],
    ["a pane of another session is not read-only", "a", "c", false],
  ])("paneIsReadOnly: %s", (_name, active, pane, readOnly) => {
    const same = withSessions({ a: "s1", b: "s1", c: "s2" }, active === "x" ? null : active);
    expect(paneIsReadOnly(same, pane)).toBe(readOnly);
  });
});

describe("changes panes", () => {
  const withChat = openPane(defaultLayout(scope), "a", chat("s1"));

  test("newChangesPaneId is the first free changes:<n>", () => {
    expect([newChangesPaneId(withChat), newChangesPaneId(openChangesPane(withChat, "s1"))]).toEqual(["changes:1", "changes:2"]);
  });

  test("openChangesPane opens one pane on the session, and a second ask points that pane at the other session and focuses it", () => {
    const first = openChangesPane(withChat, "s1");
    expect([first.active, first.panes["changes:1"]]).toEqual(["changes:1", { kind: PaneKind.Changes, title: "Changes", sessionId: "s1" }]);
    const again = openChangesPane(focusPane(first, "a"), "s2");
    expect([Object.keys(again.panes).filter((id) => id.startsWith("changes")), again.active, again.panes["changes:1"]?.sessionId]).toEqual([["changes:1"], "changes:1", "s2"]);
    expect(parseLayout(JSON.parse(JSON.stringify(again)), scope).panes["changes:1"]?.kind).toBe(PaneKind.Changes);
  });
});

describe("browser panes", () => {
  const browser: PaneRef = { kind: PaneKind.Browser };
  const withBrowser = splitActive(openPane(defaultLayout(scope), "a", chat("s1")), Axis.Row, "browser:1", browser);

  test("a pane without a session survives normalize (even when no session exists) and has no session of its own", () => {
    const kept = normalize(withBrowser, () => false);
    expect(Object.keys(kept.panes)).toEqual(["browser:1"]);
    expect([kept.active, sessionOfFocusedPane(kept)]).toEqual(["browser:1", null]);
  });

  test("newBrowserPaneId is the first free browser:<n>", () => {
    expect([newBrowserPaneId(defaultLayout(scope)), newBrowserPaneId(withBrowser)]).toEqual(["browser:1", "browser:2"]);
  });

  test("setPaneUrl saves the url in the pane, survives a parse, and changes nothing for an unknown pane or the same url", () => {
    const set = setPaneUrl(withBrowser, "browser:1", "http://localhost:3000/");
    expect(set.panes["browser:1"]).toEqual({ kind: PaneKind.Browser, url: "http://localhost:3000/" });
    expect(parseLayout(JSON.parse(JSON.stringify(set)), scope).panes["browser:1"]?.url).toBe("http://localhost:3000/");
    expect(setPaneUrl(set, "browser:1", "http://localhost:3000/")).toBe(set);
    expect(setPaneUrl(set, "nope", "http://localhost:1/")).toBe(set);
  });
});

describe("plugin panes", () => {
  const chat = openPane(defaultLayout(scope), "chat:s1", { kind: PaneKind.Chat, sessionId: "s1" });
  const opened = openPluginPane(chat, "ui-plugins/hello.notes", "Notes");

  test.each([
    ["opens in a new group beside the focused pane", opened, 2, pluginPaneId("ui-plugins/hello.notes")],
    ["a second open of the same entry only focuses it", openPluginPane(focusPaneOf(opened), "ui-plugins/hello.notes", "Notes"), 2, pluginPaneId("ui-plugins/hello.notes")],
    ["another entry is another pane", openPluginPane(opened, "ui-plugins/hello.todo"), 3, pluginPaneId("ui-plugins/hello.todo")],
  ])("%s", (_name, doc, groups, active) => {
    expect(groupsOf(doc.dock)).toHaveLength(groups);
    expect(doc.active).toBe(active);
  });

  test("the pane keeps its entry and title through a parse", () => {
    const back = parseLayout(JSON.parse(JSON.stringify(opened)), scope);
    expect(back.panes[pluginPaneId("ui-plugins/hello.notes")]).toEqual({ kind: PaneKind.Plugin, pluginEntry: "ui-plugins/hello.notes", title: "Notes" });
  });
});

function focusPaneOf(doc: LayoutDoc): LayoutDoc {
  return { ...doc, active: "chat:s1" };
}

describe("terminal panes", () => {
  const chat = openPane(defaultLayout(scope), "chat:s1", { kind: PaneKind.Chat, sessionId: "s1" });

  test("a terminal opens in a new group to the right and saves only its id, folder and title", () => {
    const doc = openTerminalPane(chat, "term_1", { cwd: "/work", title: "bash" });
    expect(doc.panes[terminalPaneId("term_1")]).toEqual({ kind: PaneKind.Terminal, terminalId: "term_1", cwd: "/work", title: "bash" });
    expect(groupsOf(doc.dock)).toHaveLength(2);
    expect(doc.active).toBe("terminal:term_1");
    expect(parseLayout(JSON.parse(JSON.stringify(doc)), scope).panes["terminal:term_1"]?.terminalId).toBe("term_1");
  });

  test("a respawn changes the terminal id in place; an unknown pane is left alone", () => {
    const doc = openTerminalPane(chat, "term_1", { cwd: "/work", title: "bash" });
    const respawned = updatePaneRef(doc, "terminal:term_1", { terminalId: "term_2" });
    expect(respawned.panes["terminal:term_1"]).toMatchObject({ terminalId: "term_2", cwd: "/work" });
    expect(updatePaneRef(doc, "nope", { terminalId: "x" })).toBe(doc);
  });
});

describe("file panes", () => {
  const base = defaultLayout(scope);
  const file = (path: string) => ({ kind: PaneKind.File, projectId: "p1", path, title: fileTabTitle(path) });

  test.each([
    ["/w/src/a.ts", "a.ts"],
    ["C:\\w\\src\\b.ts", "b.ts"],
    ["/w/dir/", "dir"],
  ])("the tab title of %s is %s", (path, title) => {
    expect(fileTabTitle(path)).toBe(title);
  });

  test.each([
    ["the same file again focuses its tab", ["/w/a.ts", "/w/b.ts", "/w/a.ts"], 2, "/w/a.ts"],
    ["another file adds a tab", ["/w/a.ts", "/w/b.ts"], 2, "/w/b.ts"],
  ])("%s", (_name, paths, tabs, active) => {
    const next = paths.reduce((current, path) => openFilePane(current, "p1", path), base);
    expect(Object.keys(next.panes)).toHaveLength(tabs);
    expect(next.active).toBe(filePaneId("p1", active!));
    expect(next.panes[filePaneId("p1", active!)]).toEqual(file(active!));
  });

  test("the same path of another project is another tab", () => {
    expect(Object.keys(openFilePane(openFilePane(base, "p1", "/w/a.ts"), "p2", "/w/a.ts").panes)).toHaveLength(2);
  });

  test("a file pane of a bound session keeps its session id through a saved layout", () => {
    const next = openFilePane(base, "p1", "/w/t1/api/a.ts", "s1");
    expect(next.panes[filePaneId("p1", "/w/t1/api/a.ts")]).toEqual({ ...file("/w/t1/api/a.ts"), sessionId: "s1" });
    const saved = JSON.parse(JSON.stringify(next)) as unknown;
    expect(parseLayout(saved, scope).panes[filePaneId("p1", "/w/t1/api/a.ts")]).toEqual({ ...file("/w/t1/api/a.ts"), sessionId: "s1" });
  });

  test("the saved layout restores the pane with its project and path", () => {
    const saved = JSON.parse(JSON.stringify(openFilePane(base, "p1", "/w/a.ts"))) as unknown;
    expect(parseLayout(saved, scope).panes[filePaneId("p1", "/w/a.ts")]).toEqual(file("/w/a.ts"));
  });
});

test("a reopened transcript tab retains its turn, path and latest source position", () => {
  const first = openTranscriptFilePane(defaultLayout(scope), "s1", "t1", "src/a.ts", { line: 3 });
  const next = openTranscriptFilePane(first, "s1", "t1", "src/a.ts", { line: 8, column: 2 });
  expect(Object.keys(next.panes)).toEqual(Object.keys(first.panes));
  const restored = parseLayout(JSON.parse(JSON.stringify(closeTab(next, next.active!))), scope);
  const reopened = reopenClosedTab(restored);
  expect(reopened.panes[reopened.active!]).toMatchObject({
    sessionId: "s1", fileTurnId: "t1", path: "src/a.ts", filePosition: { line: 8, column: 2 },
  });
});

test("historical diff tabs retain their identity on restore and repeated review focuses the same file", () => {
  const scope = { kind: LayoutScopeKind.Project, id: "p-diff" };
  const first = openTurnDiffPane(defaultLayout(scope), "s1", "t1", "src/a.ts");
  const second = openTurnDiffPane(first, "s1", "t2", "src/a.ts");
  const again = openTurnDiffPane(second, "s1", "t1", "src/a.ts");
  expect(Object.keys(again.panes)).toHaveLength(2);
  expect(again.active).toBe(first.active);
  const restored = parseLayout(JSON.parse(JSON.stringify(again)), scope);
  expect(restored.panes[first.active!]).toMatchObject({ kind: PaneKind.File, sessionId: "s1", turnId: "t1", path: "src/a.ts" });
});

describe("working-tree diff panes", () => {
  const session = { sessionId: "s1" };
  const project = { projectId: "p1", workspace: "fix-1" };
  const base = doc(group("g1", ["a"]), ["a"], "a");

  test.each([
    ["session target", session, "git-diff:s:s1:C:/r:staged:src/a.ts", { kind: PaneKind.File, sessionId: "s1", gitRepo: "C:/r", gitDiffScope: "staged", path: "src/a.ts", title: "a.ts (staged)" }, "src/a.ts"],
    ["project task folder, all changes", project, "git-diff:p:p1:fix-1:C:/r:staged:all", { kind: PaneKind.File, projectId: "p1", workspace: "fix-1", gitRepo: "C:/r", gitDiffScope: "staged", title: "All changes (staged)" }, undefined],
  ])("%s: the id and the ref, which survive a saved round trip", (_name, target, id, ref, path) => {
    const opened = openGitDiff(base, "staged", { target, repo: "C:/r", ...(path === undefined ? {} : { path }) });
    expect(opened.active).toBe(id);
    expect(opened.panes[id]).toEqual(ref as PaneRef);
    expect(parseLayout(JSON.parse(JSON.stringify(opened)), scope).panes[id]).toEqual(ref as PaneRef);
  });

  test("a repeat open focuses the tab and another scope is another tab", () => {
    const first = openGitDiff(base, "unstaged", { target: session, repo: "r", path: "a.ts" });
    const other = focusPane(first, "a");
    expect(openGitDiff(other, "unstaged", { target: session, repo: "r", path: "a.ts" }).active).toBe(gitDiffPaneId(session, "r", "unstaged", "a.ts"));
    expect(Object.keys(openGitDiff(other, "unstaged", { target: session, repo: "r", path: "a.ts" }).panes)).toHaveLength(2);
    expect(Object.keys(openGitDiff(first, "staged", { target: session, repo: "r", path: "a.ts" }).panes)).toHaveLength(3);
  });

  test("a saved pane with a scope that is not known is refused", () => {
    const raw = JSON.parse(JSON.stringify(openGitDiff(base, "staged", { target: session, repo: "r" })));
    raw.panes[gitDiffPaneId(session, "r", "staged")].gitDiffScope = "everything";
    expect(parseLayout(raw, scope)).toEqual(defaultLayout(scope));
  });
});
