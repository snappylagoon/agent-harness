import { describe, expect, test } from "bun:test";

import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { defaultLayout, draftPaneOf, groupsOf, isDraftPane, openDraftPane, openSessionPane, parseLayout } from "@agent-harness/app/features/layout/Layout";
import type { LayoutDoc } from "@agent-harness/app/features/layout/Layout";
import { selectionPath } from "@agent-harness/app/features/navigation/Controller";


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

describe("the address of a draft tab", () => {
  test("a focused draft is the new-session address of its scope", () => {
    expect(selectionPath(openDraftPane(withChats("a")))).toBe("/chats/new");
    expect(selectionPath(openDraftPane(defaultLayout({ kind: LayoutScopeKind.Project, id: "p1" })))).toBe("/projects/p1/new");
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
