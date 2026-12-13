import { describe, expect, test } from "bun:test";

import { CHAT_TAB_ID, TASKS_TAB_ID, activeAfterClose, activeOf, closeTab, fixedTabs, openTab, sessionTab, sessionTabId } from "@agent-harness/app/features/tabs/Tabs";

describe("the tabs of a chat", () => {
  test("the fixed tabs are Tasks then the chat, and cannot be closed", () => {
    const tabs = fixedTabs("s1", "Lead");
    expect(tabs.map((tab) => [tab.id, tab.label, tab.closable])).toEqual([[TASKS_TAB_ID, "Tasks", false], [CHAT_TAB_ID, "Lead", false]]);
  });

  test("opening a tab twice keeps one, in its first place; closing removes it", () => {
    const once = openTab([], sessionTab("a1", "explorer"));
    const twice = openTab(openTab(once, sessionTab("b1", "builder")), sessionTab("a1", "explorer"));
    expect(twice.map((tab) => tab.id)).toEqual([sessionTabId("a1"), sessionTabId("b1")]);
    expect(closeTab(twice, sessionTabId("a1")).map((tab) => tab.id)).toEqual([sessionTabId("b1")]);
  });

  test.each([
    ["another tab was closed: the shown one stays", "session:b", "session:c", "session:c"],
    ["the shown one was closed: the one before it", "session:b", "session:b", "session:a"],
    ["the first opened one was closed: the chat", "session:a", "session:a", CHAT_TAB_ID],
  ])("after a close, %s", (_name, closed, active, expected) => {
    const all = [...fixedTabs("s1", "Lead"), sessionTab("a", "x"), sessionTab("b", "y"), sessionTab("c", "z")];
    expect(activeAfterClose(all, closed, active)).toBe(expected);
  });

  test("a shown tab that is gone falls back to the chat", () => {
    expect(activeOf(fixedTabs("s1", "Lead"), "session:gone")).toBe(CHAT_TAB_ID);
  });
});
