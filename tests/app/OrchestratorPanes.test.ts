import { describe, expect, test } from "bun:test";

import { PaneKind } from "@agent-harness/app/features/layout/Constants";
import { chatPanesFull, closePane, defaultLayout, delegateTasksWanted, ensureTasksPane, groupsOf, openAgentPane, openNewChatPane, openPane, openSessionPane, showTasksPane, tasksPaneId } from "@agent-harness/app/features/layout/Layout";
import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";

// An orchestrator chat as panes of the dock: its Tasks before its chat, its agents after them, in one group.

const scope = { kind: LayoutScopeKind.Global, id: "" } as const;
const withChat = (id: string) => openPane(defaultLayout(scope), `chat:${id}`, { kind: PaneKind.Chat, sessionId: id });
const tabsOf = (doc: ReturnType<typeof withChat>): string[] => [...(groupsOf(doc.dock)[0]?.tabs ?? [])];

describe("orchestrator panes", () => {
  test("Tasks goes before the chat, keeps the focus where it was, and is added once", () => {
    const doc = ensureTasksPane(withChat("a"), "a");
    expect(tabsOf(doc)).toEqual([tasksPaneId("a"), "chat:a"]);
    expect(doc.active).toBe("chat:a");
    expect(doc.panes[tasksPaneId("a")]?.kind).toBe(PaneKind.Tasks);
    expect(ensureTasksPane(doc, "a")).toBe(doc);
  });

  test("Tasks of a chat that is not open changes nothing", () => {
    const doc = withChat("a");
    expect(ensureTasksPane(doc, "b")).toBe(doc);
  });

  test("an agent opens as the last tab of the group of its root chat and is focused; opening it again only focuses it", () => {
    const base = ensureTasksPane(withChat("a"), "a");
    const doc = openAgentPane(base, "a", "child", "researcher");
    expect(tabsOf(doc)).toEqual([tasksPaneId("a"), "chat:a", "chat:child"]);
    expect(doc.active).toBe("chat:child");
    expect(doc.panes["chat:child"]).toEqual({ kind: PaneKind.Chat, sessionId: "child", title: "researcher" });
    const again = openAgentPane({ ...doc, active: "chat:a" }, "a", "child", "researcher");
    expect(tabsOf(again)).toEqual(tabsOf(doc));
    expect(again.active).toBe("chat:child");
  });

  test("showing another session in the chat pane takes the Tasks tab of the old one with it", () => {
    const doc = openSessionPane(ensureTasksPane(withChat("a"), "a"), "b", { mode: "focus-or-replace" });
    expect(tabsOf(doc)).toEqual(["chat:a"]);
    expect(doc.panes["chat:a"]?.sessionId).toBe("b");
  });

  test.each([
    ["a delegate opened on its own route (its root chat is not open)", withChat("child"), "child", true],
    ["a delegate opened beside its root chat", openAgentPane(withChat("root"), "root", "child", "researcher"), "child", false],
    ["a root chat (its Tasks come from the orchestrator rule)", withChat("root"), "root", false],
  ])("Tasks tab of a delegate: %s", (_name, doc, sessionId, wanted) => {
    expect(delegateTasksWanted(doc, sessionId, "root")).toBe(wanted);
  });

  test("the + menu opens Tasks: made once, focused; a chat that is not open changes nothing", () => {
    const doc = showTasksPane(withChat("a"), "a");
    expect(tabsOf(doc)).toEqual([tasksPaneId("a"), "chat:a"]);
    expect(doc.active).toBe(tasksPaneId("a"));
    expect(showTasksPane({ ...doc, active: "chat:a" }, "a").active).toBe(tasksPaneId("a"));
    expect(showTasksPane(withChat("a"), "zzz")).toEqual(withChat("a"));
  });

  test("the + menu opens a new chat as a tab of the focused group, up to the cap of 8 chat panes", () => {
    const ids = Array.from({ length: 8 }, (_, at) => `s${at}`);
    const full = ids.reduce((doc, id) => openNewChatPane(doc, id), defaultLayout(scope));
    expect(chatPanesFull(full)).toBe(true);
    expect(chatPanesFull(withChat("a"))).toBe(false);
    expect(openNewChatPane(full, "s9")).toBe(full);
    expect(tabsOf(openNewChatPane(withChat("a"), "b"))).toEqual(["chat:a", "chat:b"]);
  });

  test.each([
    ["the chat pane", "chat:a", [] as string[]],
    ["the Tasks pane", tasksPaneId("a"), ["chat:a"]],
  ])("closing %s through closePane: the Tasks tab follows its chat, the chat does not follow its Tasks", (_name, closed, left) => {
    expect(Object.keys(closePane(ensureTasksPane(withChat("a"), "a"), closed).panes)).toEqual(left);
  });

  test("closing one of two panes of a chat keeps its Tasks tab", () => {
    const base = ensureTasksPane(withChat("a"), "a");
    const twice = openPane(base, "chat:a:2", { kind: PaneKind.Chat, sessionId: "a" });
    expect(Object.keys(closePane(twice, "chat:a:2").panes).sort()).toEqual(["chat:a", tasksPaneId("a")]);
  });
});
