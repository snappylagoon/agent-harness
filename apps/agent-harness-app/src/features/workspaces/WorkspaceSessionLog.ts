import { LineageKind } from "@agent-harness/protocol";
import { TaskFolderPhase } from "@agent-harness/protocol/TaskFolderPhase";

import type { WorkspaceListItem, WorkspaceStatusItem } from "./WorkspaceRows";

export const SessionWorktreeDisposition = {
  MergedClean: "merged_clean",
  Unmerged: "unmerged",
  Dirty: "dirty",
  InUse: "in_use",
  Removed: "removed",
} as const;
export type SessionWorktreeDisposition = (typeof SessionWorktreeDisposition)[keyof typeof SessionWorktreeDisposition];

export interface LineageEntryLike {
  readonly id: string;
  readonly parent: { readonly kind: string; readonly id: string };
  readonly child: { readonly kind: string; readonly id: string };
  readonly origin: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly checkouts?: readonly {
    readonly repo: string;
    readonly path: string;
    readonly branch: string | null;
    readonly branchCreated: boolean;
  }[] | null;
}

export interface SessionTitleItem {
  readonly id: string;
  readonly title: string | null;
}

export interface SessionLogCheckoutView {
  readonly repo: string;
  readonly path: string;
  readonly branch: string | null;
  readonly branchCreated: boolean;
}

export interface SessionLogEntryView {
  readonly workspace: string;
  readonly parentKind: string;
  readonly parentId: string;
  readonly origin: string;
  readonly createdAt: string;
  readonly present: boolean;
  readonly disposition: SessionWorktreeDisposition;
  readonly badgeLabel: string;
  readonly safeToClean: boolean;
  readonly ahead: number | null;
  readonly sessionCount: number;
  readonly checkouts: readonly SessionLogCheckoutView[];
}

export interface SessionLogGroupView {
  readonly groupKey: string;
  readonly parentKind: string;
  readonly parentId: string;
  readonly sessionTitle: string | null;
  readonly latestAt: string;
  readonly cleanableNames: readonly string[];
  readonly entries: readonly SessionLogEntryView[];
}

export function workspaceNameOfChild(projectId: string, childId: string): string {
  const prefix = `${projectId}/`;
  return childId.startsWith(prefix) ? childId.slice(prefix.length) : childId;
}

export function liveWorkspaceStats(
  item: WorkspaceListItem | undefined,
  statusItem: WorkspaceStatusItem | undefined,
): {
  readonly present: boolean;
  readonly dirty: boolean;
  readonly unmerged: boolean;
  readonly ahead: number | null;
  readonly sessionCount: number;
  readonly disposition: SessionWorktreeDisposition;
  readonly badgeLabel: string;
  readonly safeToClean: boolean;
} {
  if (item === undefined || item.phase === TaskFolderPhase.Missing) {
    return {
      present: false,
      dirty: false,
      unmerged: false,
      ahead: null,
      sessionCount: item?.sessions.length ?? 0,
      disposition: SessionWorktreeDisposition.Removed,
      badgeLabel: "Removed",
      safeToClean: false,
    };
  }
  const statusByRepo = new Map((statusItem?.repos ?? []).map((repo) => [repo.name, repo]));
  let dirty = false;
  let unmerged = false;
  let totalAhead = 0;
  let hasAhead = false;
  for (const repo of item.repos) {
    const git = statusByRepo.get(repo.name);
    if (git !== undefined ? git.dirtyCount > 0 : repo.dirty) dirty = true;
    const repoAhead = git?.ahead ?? null;
    if (repoAhead !== null && repoAhead > 0) {
      hasAhead = true;
      totalAhead += repoAhead;
    }
    if (repo.unmerged === true || (repoAhead !== null && repoAhead > 0)) {
      unmerged = true;
    }
  }
  const ahead = hasAhead ? totalAhead : null;
  const sessionCount = item.sessions.length;
  const ready = item.phase === TaskFolderPhase.Ready;

  if (unmerged) {
    return {
      present: true,
      dirty,
      unmerged: true,
      ahead,
      sessionCount,
      disposition: SessionWorktreeDisposition.Unmerged,
      badgeLabel: ahead !== null ? `Unmerged (\u2191${ahead})` : "Unmerged",
      safeToClean: false,
    };
  }
  if (dirty) {
    return {
      present: true,
      dirty: true,
      unmerged: false,
      ahead,
      sessionCount,
      disposition: SessionWorktreeDisposition.Dirty,
      badgeLabel: "Dirty",
      safeToClean: false,
    };
  }
  if (sessionCount > 0 || !ready) {
    return {
      present: true,
      dirty: false,
      unmerged: false,
      ahead,
      sessionCount,
      disposition: SessionWorktreeDisposition.InUse,
      badgeLabel: sessionCount > 0 ? "Active" : "Busy",
      safeToClean: false,
    };
  }
  return {
    present: true,
    dirty: false,
    unmerged: false,
    ahead,
    sessionCount: 0,
    disposition: SessionWorktreeDisposition.MergedClean,
    badgeLabel: "Merged \u00b7 clean",
    safeToClean: true,
  };
}

export function cleanableWorkspaces(
  list: readonly WorkspaceListItem[],
  status: readonly WorkspaceStatusItem[] | null | undefined,
): string[] {
  const statusByName = new Map((status ?? []).map((item) => [item.name, item]));
  return list
    .filter((item) => liveWorkspaceStats(item, statusByName.get(item.name)).safeToClean)
    .map((item) => item.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function preservedWorkspacesSummary(
  list: readonly WorkspaceListItem[],
  status: readonly WorkspaceStatusItem[] | null | undefined,
): { readonly unmerged: number; readonly dirty: number; readonly active: number } {
  const statusByName = new Map((status ?? []).map((item) => [item.name, item]));
  let unmerged = 0;
  let dirty = 0;
  let active = 0;
  for (const item of list) {
    const stats = liveWorkspaceStats(item, statusByName.get(item.name));
    if (stats.disposition === SessionWorktreeDisposition.Unmerged) unmerged += 1;
    else if (stats.disposition === SessionWorktreeDisposition.Dirty) dirty += 1;
    else if (stats.disposition === SessionWorktreeDisposition.InUse) active += 1;
  }
  return { unmerged, dirty, active };
}

export function formatCleanMergedReceipt(
  removedNames: readonly string[],
  preserved: { readonly unmerged: number; readonly dirty: number; readonly active: number },
): string {
  const count = removedNames.length;
  const head = count === 1 ? `Cleaned 1 merged workspace (${removedNames[0]}).` : `Cleaned ${count} merged workspaces.`;
  const kept: string[] = [];
  if (preserved.unmerged > 0) kept.push(`${preserved.unmerged} unmerged`);
  if (preserved.dirty > 0) kept.push(`${preserved.dirty} dirty`);
  if (preserved.active > 0) kept.push(`${preserved.active} active`);
  return kept.length === 0 ? head : `${head} Preserved ${kept.join(", ")}.`;
}

export function buildSessionLogGroups(input: {
  readonly projectId: string;
  readonly lineage: readonly LineageEntryLike[];
  readonly list: readonly WorkspaceListItem[];
  readonly status?: readonly WorkspaceStatusItem[] | null | undefined;
  readonly sessions?: readonly SessionTitleItem[] | null | undefined;
}): SessionLogGroupView[] {
  const { projectId, lineage, list, status, sessions } = input;
  const liveByName = new Map(list.map((item) => [item.name, item]));
  const statusByName = new Map((status ?? []).map((item) => [item.name, item]));
  const titleBySession = new Map((sessions ?? []).map((s) => [s.id, s.title]));

  interface Merged {
    readonly workspace: string;
    readonly parentKind: string;
    readonly parentId: string;
    origin: string;
    createdAt: string;
    latestAt: string;
    readonly checkouts: Map<string, SessionLogCheckoutView>;
  }

  const merged = new Map<string, Merged>();
  for (const row of lineage) {
    if (row.child.kind !== LineageKind.TaskFolder) continue;
    const workspace = workspaceNameOfChild(projectId, row.child.id);
    const key = `${row.parent.kind}\0${row.parent.id}\0${workspace}`;
    const existing = merged.get(key);
    if (existing === undefined) {
      const checkouts = new Map<string, SessionLogCheckoutView>();
      for (const co of row.checkouts ?? []) {
        checkouts.set(`${co.repo}\0${co.path}`, co);
      }
      merged.set(key, {
        workspace,
        parentKind: row.parent.kind,
        parentId: row.parent.id,
        origin: row.origin,
        createdAt: row.createdAt,
        latestAt: row.createdAt,
        checkouts,
      });
    } else {
      if (row.createdAt < existing.createdAt) existing.createdAt = row.createdAt;
      if (row.createdAt > existing.latestAt) existing.latestAt = row.createdAt;
      for (const co of row.checkouts ?? []) {
        const coKey = `${co.repo}\0${co.path}`;
        const prev = existing.checkouts.get(coKey);
        existing.checkouts.set(
          coKey,
          prev === undefined ? co : { ...co, branchCreated: prev.branchCreated || co.branchCreated, branch: co.branch ?? prev.branch },
        );
      }
    }
  }

  const groupsByParent = new Map<string, { parentKind: string; parentId: string; entries: SessionLogEntryView[]; latestAt: string }>();

  for (const item of merged.values()) {
    const live = liveByName.get(item.workspace);
    const stats = liveWorkspaceStats(live, statusByName.get(item.workspace));
    const checkouts = [...item.checkouts.values()];
    if (checkouts.length === 0 && live !== undefined) {
      for (const repo of live.repos) {
        checkouts.push({ repo: repo.name, path: `${item.workspace}/${repo.name}`, branch: repo.branch, branchCreated: false });
      }
    }
    const entry: SessionLogEntryView = {
      workspace: item.workspace,
      parentKind: item.parentKind,
      parentId: item.parentId,
      origin: item.origin,
      createdAt: item.createdAt,
      present: stats.present,
      disposition: stats.disposition,
      badgeLabel: stats.badgeLabel,
      safeToClean: stats.safeToClean,
      ahead: stats.ahead,
      sessionCount: stats.sessionCount,
      checkouts,
    };
    const groupKey = `${item.parentKind}:${item.parentId}`;
    const group = groupsByParent.get(groupKey);
    if (group === undefined) {
      groupsByParent.set(groupKey, {
        parentKind: item.parentKind,
        parentId: item.parentId,
        entries: [entry],
        latestAt: item.latestAt,
      });
    } else {
      group.entries.push(entry);
      if (item.latestAt > group.latestAt) group.latestAt = item.latestAt;
    }
  }

  return [...groupsByParent.entries()]
    .map(([groupKey, group]): SessionLogGroupView => {
      const sorted = [...group.entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.workspace.localeCompare(b.workspace));
      const cleanableNames = [...new Set(sorted.filter((e) => e.safeToClean).map((e) => e.workspace))];
      return {
        groupKey,
        parentKind: group.parentKind,
        parentId: group.parentId,
        sessionTitle: group.parentKind === LineageKind.Session ? (titleBySession.get(group.parentId) ?? null) : null,
        latestAt: group.latestAt,
        cleanableNames,
        entries: sorted,
      };
    })
    .sort((a, b) => b.latestAt.localeCompare(a.latestAt) || a.groupKey.localeCompare(b.groupKey));
}

export const WorkspaceCleanupStatus = {
  Idle: "idle",
  Cleaning: "cleaning",
} as const;
export type WorkspaceCleanupStatus = (typeof WorkspaceCleanupStatus)[keyof typeof WorkspaceCleanupStatus];

export const WorkspaceCleanupEventKind = {
  Start: "start",
  Finish: "finish",
} as const;
export type WorkspaceCleanupEventKind = (typeof WorkspaceCleanupEventKind)[keyof typeof WorkspaceCleanupEventKind];

export type WorkspaceCleanupState =
  | { readonly status: typeof WorkspaceCleanupStatus.Idle }
  | { readonly status: typeof WorkspaceCleanupStatus.Cleaning; readonly targetNames: readonly string[] };

export type WorkspaceCleanupEvent =
  | { readonly kind: typeof WorkspaceCleanupEventKind.Start; readonly targetNames: readonly string[] }
  | { readonly kind: typeof WorkspaceCleanupEventKind.Finish };

export function initialWorkspaceCleanup(): WorkspaceCleanupState {
  return { status: WorkspaceCleanupStatus.Idle };
}

export function reduceWorkspaceCleanup(state: WorkspaceCleanupState, event: WorkspaceCleanupEvent): WorkspaceCleanupState {
  switch (event.kind) {
    case WorkspaceCleanupEventKind.Start:
      return state.status === WorkspaceCleanupStatus.Idle && event.targetNames.length > 0
        ? { status: WorkspaceCleanupStatus.Cleaning, targetNames: event.targetNames }
        : state;
    case WorkspaceCleanupEventKind.Finish:
      return { status: WorkspaceCleanupStatus.Idle };
  }
}
