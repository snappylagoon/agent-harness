import { expect, test } from "bun:test";

import { TaskFolderPhase } from "@agent-harness/protocol/TaskFolderPhase";

import { workspaceRows } from "@agent-harness/app/features/workspaces/WorkspaceRows";
import type { WorkspaceListItem, WorkspaceStatusItem } from "@agent-harness/app/features/workspaces/WorkspaceRows";

const item = (name: string, phase: TaskFolderPhase = TaskFolderPhase.Ready, sessions: string[] = []): WorkspaceListItem => ({
  name,
  phase,
  sessions,
  repos: [{ name: "api", branch: "feat", dirty: false }],
});
const status = (name: string, ahead: number | null, behind: number | null, dirty_count = 0): WorkspaceStatusItem => ({
  name,
  repos: [{ name: "api", dirty_count, ahead, behind }],
});

test.each([
  [TaskFolderPhase.Ready, null],
  [TaskFolderPhase.Creating, "Creating"],
  [TaskFolderPhase.RollingBack, "Rolling back"],
  [TaskFolderPhase.Removing, "Removing"],
  [TaskFolderPhase.Missing, "Missing"],
])("phase %s has the label %p", (phase, label) => {
  expect(workspaceRows([item("a", phase)], [])[0]!.phaseLabel).toBe(label);
});

test.each([
  ["counts from the status", status("a", 2, 1, 3), { ahead: 2, behind: 1, dirty: true }],
  ["null counts have no badge", status("a", null, null), { ahead: null, behind: null, dirty: false }],
])("%s", (_name, entry, expected) => {
  expect(workspaceRows([item("a")], [entry])[0]!.repos[0]).toMatchObject(expected);
});

test("a missing status keeps the list values and has no badges", () => {
  const list = [{ ...item("a"), repos: [{ name: "api", branch: "feat", dirty: true }] }];
  for (const none of [null, undefined, [], [status("other", 1, 1)]]) {
    expect(workspaceRows(list, none)[0]!.repos[0]).toEqual({ name: "api", branch: "feat", dirty: true, ahead: null, behind: null });
  }
});

test("rows sort by name and count the sessions", () => {
  const rows = workspaceRows([item("b", TaskFolderPhase.Ready, ["s1", "s2"]), item("a")], []);
  expect(rows.map((row) => [row.name, row.sessionCount])).toEqual([["a", 0], ["b", 2]]);
});
