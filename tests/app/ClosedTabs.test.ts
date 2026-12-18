import { expect, test } from "bun:test";
import { Axis, LayoutScopeKind, MAX_CLOSED_TABS, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { closeTab, defaultLayout, groupsOf, openPane, parseLayout, reopenClosedTab, splitActive } from "@agent-harness/app/features/layout/Layout";
import { projectTasksPaneId } from "@agent-harness/app/features/layout/ProjectTasksIdentity";

const scope = { kind: LayoutScopeKind.Global, id: "" };
const base = () => openPane(openPane(defaultLayout(scope), "a", { kind: PaneKind.Chat, sessionId: "a" }), "b", { kind: PaneKind.Browser, url: "https://example.com", title: "Example", color: "blue" });

test("closed tabs reopen in reverse order with their references and positions", () => {
  const original = base();
  let doc = closeTab(closeTab(original, "b"), "a");
  doc = reopenClosedTab(doc);
  expect(doc.active).toBe("a");
  doc = reopenClosedTab(doc);
  expect(groupsOf(doc.dock)[0]?.tabs).toEqual(["a", "b"]);
  expect(doc.panes).toEqual(original.panes);
  expect(doc.active).toBe("b");
  expect(reopenClosedTab(doc)).toBe(doc);
});

test.each(["unknown", "pinned", "project Tasks"])("closing %s does not add history", (kind) => {
  const doc = kind === "project Tasks" ? openPane(defaultLayout({ kind: LayoutScopeKind.Project, id: "p" }), projectTasksPaneId("p"), { kind: PaneKind.Tasks }) : openPane(defaultLayout(scope), "a", { kind: PaneKind.Chat, pinned: kind === "pinned" });
  expect(closeTab(doc, kind === "unknown" ? "missing" : kind === "project Tasks" ? projectTasksPaneId("p") : "a")).toBe(doc);
});

test("a disappeared group restores into the active group without overwriting a reused id", () => {
  const original = splitActive(base(), Axis.Row, "c", { kind: PaneKind.Browser, url: "https://old.example" });
  const doc = reopenClosedTab(openPane(closeTab(original, "c"), "c", { kind: PaneKind.Browser, url: "https://new.example" }));
  expect(doc.panes.c?.url).toBe("https://new.example");
  expect(doc.panes[doc.active!]?.url).toBe("https://old.example");
  expect(groupsOf(doc.dock)).toHaveLength(1);
});

test("history is bounded", () => {
  let doc = defaultLayout(scope);
  for (let i = 0; i < MAX_CLOSED_TABS + 3; i++) doc = closeTab(openPane(doc, `${i}`, { kind: PaneKind.Chat }), `${i}`);
  expect(doc.closedTabs).toHaveLength(MAX_CLOSED_TABS);
  expect(doc.closedTabs?.[0]?.id).toBe("3");
});

test("a restored history entry for a missing session is discarded", () => {
  const saved = closeTab(base(), "a");
  const doc = parseLayout(saved, scope, (id) => id !== "a");
  expect(reopenClosedTab(doc)).toBe(doc);
});

test.each([null, "invalid", [{ id: "bad", ref: { kind: "invalid" }, groupId: "g1", index: 0 }]])("invalid history %j leaves the open layout usable", (closedTabs) => {
  const doc = parseLayout({ ...base(), closedTabs }, scope);
  expect(doc.panes).toEqual(base().panes);
  expect(reopenClosedTab(doc)).toBe(doc);
});
