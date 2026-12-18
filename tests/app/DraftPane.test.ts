import { describe, expect, test } from "bun:test";

import { LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { bindDraftPane, defaultLayout, draftPaneOf, groupsOf, isDraftPane, openDraftPane, openSessionPane, parseLayout } from "@agent-harness/app/features/layout/Layout";
import type { LayoutDoc } from "@agent-harness/app/features/layout/Layout";
import { selectionPath } from "@agent-harness/app/features/navigation/Controller";

// "New session" is a tab of the dock: a draft chat pane (a chat pane with no session). Opening it keeps every open tab; the first message binds it to the session.

const scope = { kind: LayoutScopeKind.Global, id: "" } as const;
const withChats = (...ids: string[]): LayoutDoc => ids.reduce((doc, id) => openSessionPane(doc, id, { mode: "open-or-activate", title: id }), defaultLayout(scope));
const tabsOf = (doc: LayoutDoc): string[] => groupsOf(doc.dock).flatMap((group) => group.tabs);

describe("openDraftPane", () => {
  test("adds one tab at the end, focuses it, and keeps the open tabs", () => {
    const next = openDraftPane(withChats("a", "b"));
    expect(tabsOf(next)).toEqual(["chat:a", "chat:b", "chat:new"]);
    expect(next.active).toBe("chat:new");
    expect(isDraftPane(next.panes["chat:new"])).toBe(true);
  });

  test("a second New session focuses the draft that exists", () => {
    const once = openDraftPane(withChats("a"));
    const back = { ...once, active: "chat:a" };
    const twice = openDraftPane(back);
    expect(tabsOf(twice)).toEqual(["chat:a", "chat:new"]);
    expect(twice.active).toBe("chat:new");
  });

  test("works in an empty layout", () => {
    const next = openDraftPane(defaultLayout(scope));
    expect(tabsOf(next)).toEqual(["chat:new"]);
    expect(draftPaneOf(next)).toBe("chat:new");
  });
});

describe("bindDraftPane", () => {
  test("the draft keeps its place and becomes the chat of the session", () => {
    const doc = openDraftPane(withChats("a", "b"));
    const bound = bindDraftPane(doc, "chat:new", "s1", "Untitled session");
    expect(tabsOf(bound)).toEqual(["chat:a", "chat:b", "chat:new"]);
    expect(bound.panes["chat:new"]).toEqual({ kind: PaneKind.Chat, sessionId: "s1", title: "Untitled session" });
    expect(draftPaneOf(bound)).toBeUndefined();
  });

  test("a later New session opens a fresh draft beside the bound one", () => {
    const bound = bindDraftPane(openDraftPane(withChats("a")), "chat:new", "s1");
    const again = openDraftPane(bound);
    expect(tabsOf(again)).toEqual(["chat:a", "chat:new", "chat:new:2"]);
    expect(again.active).toBe("chat:new:2");
  });

  test("a session that already has a tab is focused and the draft closes", () => {
    const doc = openDraftPane(withChats("a", "b"));
    const bound = bindDraftPane(doc, "chat:new", "b");
    expect(tabsOf(bound)).toEqual(["chat:a", "chat:b"]);
    expect(bound.active).toBe("chat:b");
  });

  test("a pane that is not a draft is not changed", () => {
    const doc = withChats("a");
    expect(bindDraftPane(doc, "chat:a", "other")).toBe(doc);
  });
});

describe("the address of a draft tab", () => {
  test("a focused draft is the new-session address of its scope", () => {
    expect(selectionPath(openDraftPane(withChats("a")))).toBe("/chats/new");
    expect(selectionPath(openDraftPane(defaultLayout({ kind: LayoutScopeKind.Project, id: "p1" })))).toBe("/projects/p1/new");
  });

  test("after the bind the address is the session's", () => {
    expect(selectionPath(bindDraftPane(openDraftPane(withChats("a")), "chat:new", "s1"))).toBe("/chats/sessions/s1");
  });
});

describe("a saved layout", () => {
  test("keeps a draft tab through a reload", () => {
    const doc = openDraftPane(withChats("a"));
    const restored = parseLayout(JSON.parse(JSON.stringify(doc)), scope);
    expect(tabsOf(restored)).toEqual(["chat:a", "chat:new"]);
    expect(isDraftPane(restored.panes["chat:new"])).toBe(true);
  });
});
