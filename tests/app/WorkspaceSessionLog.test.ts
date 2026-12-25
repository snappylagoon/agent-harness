import { describe, expect, test } from "bun:test";

import { LineageKind } from "@agent-harness/protocol";
import { TaskFolderPhase } from "@agent-harness/protocol/TaskFolderPhase";

import type { WorkspaceListItem, WorkspaceStatusItem } from "@agent-harness/app/features/workspaces/WorkspaceRows";
import {
  SessionWorktreeDisposition,
  WorkspaceCleanupEventKind,
  WorkspaceCleanupStatus,
  buildSessionLogGroups,
  cleanableWorkspaces,
  formatCleanMergedReceipt,
  initialWorkspaceCleanup,
  liveWorkspaceStats,
  preservedWorkspacesSummary,
  reduceWorkspaceCleanup,
} from "@agent-harness/app/features/workspaces/WorkspaceSessionLog";
import type { LineageEntryLike } from "@agent-harness/app/features/workspaces/WorkspaceSessionLog";

const ws = (
  name: string,
  over: { phase?: TaskFolderPhase; sessions?: string[]; dirty?: boolean; unmerged?: boolean } = {},
): WorkspaceListItem => ({
  name,
  phase: over.phase ?? TaskFolderPhase.Ready,
  sessions: over.sessions ?? [],
  repos: [{ name: "api", branch: name, dirty: over.dirty ?? false, ...(over.unmerged === undefined ? {} : { unmerged: over.unmerged }) }],
});

const st = (name: string, ahead: number | null, dirtyCount = 0): WorkspaceStatusItem => ({
  name,
  repos: [{ name: "api", dirtyCount, ahead, behind: 0 }],
});

describe("liveWorkspaceStats and cleanableWorkspaces", () => {
  test.each([
    ["missing workspace", undefined, undefined, SessionWorktreeDisposition.Removed, "Removed", false],
    ["missing phase", ws("m", { phase: TaskFolderPhase.Missing }), undefined, SessionWorktreeDisposition.Removed, "Removed", false],
    ["unmerged with ahead count", ws("u", { unmerged: true }), st("u", 3), SessionWorktreeDisposition.Unmerged, "Unmerged (\u21913)", false],
    ["unmerged from ahead count alone", ws("u2"), st("u2", 1), SessionWorktreeDisposition.Unmerged, "Unmerged (\u21911)", false],
    ["unmerged without ahead count", ws("u3", { unmerged: true }), undefined, SessionWorktreeDisposition.Unmerged, "Unmerged", false],
    ["dirty workspace", ws("d", { dirty: true }), st("d", 0, 2), SessionWorktreeDisposition.Dirty, "Dirty", false],
    ["active session bound", ws("a", { sessions: ["s1"] }), st("a", 0), SessionWorktreeDisposition.InUse, "Active", false],
    ["creating phase", ws("c", { phase: TaskFolderPhase.Creating }), undefined, SessionWorktreeDisposition.InUse, "Busy", false],
    ["merged and clean", ws("ok"), st("ok", 0), SessionWorktreeDisposition.MergedClean, "Merged \u00b7 clean", true],
  ] as const)("%s -> %s (%s)", (_label, item, status, expectedDisp, expectedBadge, expectedSafe) => {
    const out = liveWorkspaceStats(item, status);
    expect(out.disposition).toBe(expectedDisp);
    expect(out.badgeLabel).toBe(expectedBadge);
    expect(out.safeToClean).toBe(expectedSafe);
  });

  test("cleanableWorkspaces picks only merged_clean items and formatCleanMergedReceipt names preserved counts", () => {
    const items = [ws("clean-b"), ws("unmerged-1", { unmerged: true }), ws("dirty-1", { dirty: true }), ws("clean-a"), ws("active-1", { sessions: ["s1"] })];
    const statuses = [st("clean-a", 0), st("clean-b", 0), st("unmerged-1", 2), st("dirty-1", 0, 1), st("active-1", 0)];
    expect(cleanableWorkspaces(items, statuses)).toEqual(["clean-a", "clean-b"]);
    const remaining = items.filter((i) => !["clean-a", "clean-b"].includes(i.name));
    const preserved = preservedWorkspacesSummary(remaining, statuses);
    expect(preserved).toEqual({ unmerged: 1, dirty: 1, active: 1 });
    expect(formatCleanMergedReceipt(["clean-a", "clean-b"], preserved)).toBe(
      "Cleaned 2 merged workspaces. Preserved 1 unmerged, 1 dirty, 1 active.",
    );
    expect(formatCleanMergedReceipt(["clean-a"], { unmerged: 0, dirty: 0, active: 0 })).toBe(
      "Cleaned 1 merged workspace (clean-a).",
    );
  });
});

describe("buildSessionLogGroups", () => {
  const row = (id: string, parentId: string, name: string, createdAt: string, withCheckouts = true): LineageEntryLike => ({
    id,
    parent: { kind: LineageKind.Session, id: parentId },
    child: { kind: LineageKind.TaskFolder, id: `prj_1/${name}` },
    origin: "orchestrator",
    createdBy: "ann",
    createdAt,
    checkouts: withCheckouts ? [{ repo: "api", path: `/p/workspaces/${name}/api`, branch: name, branchCreated: true }] : [],
  });

  test("groups by session, resolves session titles, deduplicates follow-up bind rows, and computes cleanableNames", () => {
    const lineage: LineageEntryLike[] = [
      row("l1", "sess-1", "wt-clean", "2026-12-25T10:00:00.000Z", true),
      row("l2", "sess-1", "wt-clean", "2026-12-25T10:01:00.000Z", false),
      row("l3", "sess-1", "wt-unmerged", "2026-12-25T10:05:00.000Z", true),
      row("l4", "sess-2", "wt-gone", "2026-12-25T11:00:00.000Z", true),
    ];
    const groups = buildSessionLogGroups({
      projectId: "prj_1",
      lineage,
      list: [ws("wt-clean"), ws("wt-unmerged", { unmerged: true })],
      status: [st("wt-clean", 0), st("wt-unmerged", 4)],
      sessions: [
        { id: "sess-1", title: "Auth refactor" },
        { id: "sess-2", title: "Old spike" },
      ],
    });
    expect(groups.map((g) => [g.parentId, g.sessionTitle, g.cleanableNames])).toEqual([
      ["sess-2", "Old spike", []],
      ["sess-1", "Auth refactor", ["wt-clean"]],
    ]);
    expect(groups[0]!.entries[0]!.badgeLabel).toBe("Removed");
    expect(groups[1]!.entries.map((e) => [e.workspace, e.badgeLabel, e.checkouts.length])).toEqual([
      ["wt-unmerged", "Unmerged (\u21914)", 1],
      ["wt-clean", "Merged \u00b7 clean", 1],
    ]);
  });
});

describe("reduceWorkspaceCleanup", () => {
  test("transitions cleanly between Idle and Cleaning and ignores empty or duplicate starts", () => {
    const s0 = initialWorkspaceCleanup();
    expect(s0).toEqual({ status: WorkspaceCleanupStatus.Idle });
    expect(reduceWorkspaceCleanup(s0, { kind: WorkspaceCleanupEventKind.Start, targetNames: [] })).toBe(s0);
    const s1 = reduceWorkspaceCleanup(s0, { kind: WorkspaceCleanupEventKind.Start, targetNames: ["a"] });
    expect(s1).toEqual({ status: WorkspaceCleanupStatus.Cleaning, targetNames: ["a"] });
    expect(reduceWorkspaceCleanup(s1, { kind: WorkspaceCleanupEventKind.Start, targetNames: ["b"] })).toBe(s1);
    expect(reduceWorkspaceCleanup(s1, { kind: WorkspaceCleanupEventKind.Finish })).toEqual({ status: WorkspaceCleanupStatus.Idle });
  });
});
