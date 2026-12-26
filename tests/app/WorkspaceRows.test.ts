import { expect, test } from "bun:test";

import { TaskFolderPhase } from "@agent-harness/protocol/TaskFolderPhase";

import { externalRows, middleTruncate, warningLine, workspaceRows, workspacesView } from "@agent-harness/app/features/workspaces/WorkspaceRows";
import type { ExternalWorktreeItem, WorkspaceListItem, WorkspaceStatusItem } from "@agent-harness/app/features/workspaces/WorkspaceRows";

const item = (name: string, phase: TaskFolderPhase = TaskFolderPhase.Ready, sessions: string[] = []): WorkspaceListItem => ({
  name,
  phase,
  sessions,
  repos: [{ name: "api", branch: "feat", dirty: false }],
});
const status = (name: string, ahead: number | null, behind: number | null, dirtyCount = 0): WorkspaceStatusItem => ({
  name,
  repos: [{ name: "api", dirtyCount, ahead, behind }],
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

const ext = (over: Partial<ExternalWorktreeItem> = {}): ExternalWorktreeItem => ({
  repo: "api", path: "/w/api-x", branch: "x", head: "abc", detached: false, locked: false, prunable: false, ...over,
});

test.each([
  ["a branch", ext(), "x", ["external"]],
  ["a detached HEAD", ext({ branch: null, detached: true }), "detached HEAD", ["external"]],
  ["locked", ext({ locked: true }), "x", ["external", "locked"]],
  ["locked and prunable", ext({ locked: true, prunable: true }), "x", ["external", "locked", "prunable"]],
  ["the main checkout", ext({ main: true }), "x", ["external", "main"]],
  ["a bare repository", ext({ branch: null, bare: true, main: true }), "bare repository", ["external", "main", "bare"]],
])("externalRows: %s", (_name, input, label, badges) => {
  const [row] = externalRows([input]);
  expect([row!.branchLabel, row!.badges]).toEqual([label, badges]);
});

test("externalRows sorts by repo, then path, and an empty input gives no rows", () => {
  const rows = externalRows([ext({ repo: "web", path: "/b" }), ext({ repo: "api", path: "/z" }), ext({ repo: "api", path: "/a" })]);
  expect(rows.map((row) => `${row.repo}${row.path}`)).toEqual(["api/a", "api/z", "web/b"]);
  expect(externalRows([])).toEqual([]);
});

test.each([
  ["short path stays", "/a/b", 10, "/a/b"],
  ["exact length stays", "0123456789", 10, "0123456789"],
  ["long path loses the middle", "/work/projects/shop-external/fix", 11, "/work\u2026l/fix"],
  ["max below 2 stays", "/abc/def", 1, "/abc/def"],
])("middleTruncate: %s", (_name, path, max, expected) => {
  expect(middleTruncate(path, max)).toBe(expected);
});

test.each<[string, number, number, "empty" | "rows"]>([
  ["both empty", 0, 0, "empty"],
  ["managed only", 1, 0, "rows"],
  ["external only", 0, 1, "rows"],
  ["both", 1, 1, "rows"],
])("workspacesView: %s", (_name, managed, external, kind) => {
  const m = Array.from({ length: managed }, (_, i) => workspaceRows([item(`w${i}`)], [])[0]!);
  const e = externalRows(Array.from({ length: external }, () => ext()));
  expect(workspacesView(m, e).kind).toBe(kind);
});

test.each([
  [undefined, null],
  [[], null],
  [["  "], null],
  [["repo a: x", " repo b: y "], "repo a: x repo b: y"],
] as const)("warningLine %p", (warnings, expected) => {
  expect(warningLine(warnings)).toBe(expected);
});
