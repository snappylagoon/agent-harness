import { expect, test } from "bun:test";

import { Axis } from "@agent-harness/app/features/layout/Constants";
import { topRightGroup } from "@agent-harness/app/features/layout/Layout";
import type { DockTree } from "@agent-harness/app/features/layout/Layout";
import { GIT_TAB, GitSubTab, ISSUES_TAB, NO_TAB, RightSidebarEventKind as Kind, RightSidebarPhase as Phase, getRightSidebar, isRightSidebarKey, reduceRightSidebar, resetRightSidebar, restoreRightSidebar, setRightSidebarGitTab, showGitHistory, showGitPanel } from "@agent-harness/app/features/surfaces/RightSidebarState";
import type { RightSidebarEvent, RightSidebarState } from "@agent-harness/app/features/surfaces/RightSidebarState";
import { releaseDom } from "./Dom";

releaseDom();

const closed: RightSidebarState = { phase: Phase.Closed, width: 320 };
const opened: RightSidebarState = { phase: Phase.Open, width: 320 };
const VIEWPORT = 2000;

test.each<[string, RightSidebarState, RightSidebarEvent, RightSidebarState]>([
  ["closed + toggle opens, width kept", closed, { kind: Kind.Toggle }, opened],
  ["closed + show opens", closed, { kind: Kind.Show }, opened],
  ["closed ignores hide", closed, { kind: Kind.Hide }, closed],
  ["closed ignores a width key", closed, { kind: Kind.SetWidth, width: 500 }, closed],
  ["open + toggle closes", opened, { kind: Kind.Toggle }, closed],
  ["open + hide closes", opened, { kind: Kind.Hide }, closed],
  ["open + width below the minimum is clamped", opened, { kind: Kind.SetWidth, width: 100 }, { phase: Phase.Open, width: 240 }],
  ["open + width above the maximum is clamped", opened, { kind: Kind.SetWidth, width: 9000 }, { phase: Phase.Open, width: 640 }],
  ["open + reset goes to the default", { phase: Phase.Open, width: 500 }, { kind: Kind.ResetWidth }, opened],
])("%s", (_name, state, event, expected) => {
  expect(reduceRightSidebar(state, event, VIEWPORT)).toEqual(expected);
});

test("a no-op event returns the same state object", () => {
  expect(reduceRightSidebar(closed, { kind: Kind.Hide }, VIEWPORT)).toBe(closed);
});

test.each<[string, unknown, string, GitSubTab, boolean]>([
  ["nothing saved", undefined, NO_TAB, GitSubTab.Changes, false],
  ["the Files tab is kept", { tab: "builtin:files", gitTab: "pr" }, "builtin:files", GitSubTab.Pr, false],
  ["the Issues tab is kept", { tab: ISSUES_TAB }, ISSUES_TAB, GitSubTab.Changes, false],
  ["an unknown saved Git sub-tab falls back", { tab: GIT_TAB, gitTab: "nope" }, GIT_TAB, GitSubTab.Changes, false],
  ["legacy workspaces", { tab: "builtin:workspaces" }, GIT_TAB, GitSubTab.Worktrees, false],
  ["legacy branches", { tab: "builtin:branches" }, GIT_TAB, GitSubTab.Changes, false],
  ["legacy Git history", { tab: "builtin:git-history" }, GIT_TAB, GitSubTab.Changes, true],
])("restoring the saved state, %s", (_name, saved, tab, gitTab, expanded) => {
  const restored = restoreRightSidebar(saved);
  expect([restored.tab, restored.gitTab, restored.gitHistoryExpanded]).toEqual([tab, gitTab, expanded]);
});

test("showGitHistory opens the sidebar on the Changes sub-tab with the history expanded; showGitPanel picks the sub-tab", () => {
  resetRightSidebar();
  const target = { projectId: "p", sessionId: "s", title: "T" };
  setRightSidebarGitTab(GitSubTab.Pr);
  showGitHistory(target);
  expect(getRightSidebar()).toMatchObject({ tab: GIT_TAB, gitTab: GitSubTab.Changes, gitHistory: target, gitHistoryExpanded: true });
  showGitPanel(GitSubTab.Worktrees);
  expect(getRightSidebar()).toMatchObject({ tab: GIT_TAB, gitTab: GitSubTab.Worktrees });
  resetRightSidebar();
});

const base = { key: "b", ctrlKey: true, metaKey: false, shiftKey: true, altKey: false, repeat: false };
test.each([
  ["Ctrl+Shift+B", base, true],
  ["Cmd+Shift+B", { ...base, ctrlKey: false, metaKey: true }, true],
  ["with Caps Lock the key is B", { ...base, key: "B" }, true],
  ["Ctrl+B is the left sidebar's", { ...base, shiftKey: false }, false],
  ["Ctrl+Alt+Shift+B is another chord", { ...base, altKey: true }, false],
  ["Shift+B alone is typing", { ...base, ctrlKey: false }, false],
  ["a held key does not repeat", { ...base, repeat: true }, false],
  ["another letter", { ...base, key: "k" }, false],
])("the shortcut, %s", (_name, event, expected) => {
  expect(isRightSidebarKey(event)).toBe(expected);
});

const group = (id: string): DockTree => ({ type: "group", id, tabs: [], active: null });
test.each<[string, DockTree, string]>([
  ["a lone group", group("a"), "a"],
  ["the last of a row", { type: "split", direction: Axis.Row, sizes: [1, 1], children: [group("a"), group("b")] }, "b"],
  ["the first of a column", { type: "split", direction: Axis.Column, sizes: [1, 1], children: [group("a"), group("b")] }, "a"],
  ["nested: a column in the last of a row", { type: "split", direction: Axis.Row, sizes: [1, 1], children: [group("a"), { type: "split", direction: Axis.Column, sizes: [1, 1], children: [group("b"), group("c")] }] }, "b"],
])("the top-right group, %s", (_name, tree, expected) => {
  expect(topRightGroup(tree)?.id).toBe(expected);
});
