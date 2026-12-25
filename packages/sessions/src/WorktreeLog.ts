import { assertNever, LineageKind } from "@agent-harness/core";
import type { LineageOrigin } from "@agent-harness/core";

import type { LineageRecord, SessionState } from "./records";
import type { WorkspaceState } from "./services/ProjectWorkspaces";

export const WorktreeLogDisposition = {
  MergedClean: "merged_clean",
  Unmerged: "unmerged",
  Dirty: "dirty",
  InUse: "in_use",
  Removed: "removed",
} as const;
export type WorktreeLogDisposition = (typeof WorktreeLogDisposition)[keyof typeof WorktreeLogDisposition];

export const WorktreePruneSkipReason = {
  Unmerged: "unmerged",
  Dirty: "dirty",
  InUse: "in_use",
  Failed: "failed",
} as const;
export type WorktreePruneSkipReason = (typeof WorktreePruneSkipReason)[keyof typeof WorktreePruneSkipReason];

export interface WorktreeLogCheckout {
  readonly repo: string;
  readonly path: string;
  readonly branch: string | null;
  readonly branchCreated: boolean;
  readonly present: boolean;
  readonly dirty: boolean;
  readonly unmerged: boolean;
}

export interface WorktreeLogEntry {
  readonly workspace: string;
  readonly parentKind: LineageKind;
  readonly parentId: string;
  readonly origin: LineageOrigin;
  readonly createdBy: string;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly presentOnDisk: boolean;
  readonly dirty: boolean;
  readonly unmerged: boolean;
  readonly activeSessions: readonly string[];
  readonly safeToClean: boolean;
  readonly disposition: WorktreeLogDisposition;
  readonly checkouts: readonly WorktreeLogCheckout[];
}

export interface WorktreeLogSessionInfo {
  readonly id: string;
  readonly title: string | null;
  readonly state: SessionState;
}

export interface WorktreeLogSessionGroup {
  readonly sessionId: string;
  readonly sessionTitle: string | null;
  readonly sessionState: SessionState | null;
  readonly earliestCreatedAt: string | null;
  readonly entries: readonly WorktreeLogEntry[];
}

export interface WorktreeLogSummary {
  readonly totalLogged: number;
  readonly presentOnDisk: number;
  readonly mergedClean: number;
  readonly unmerged: number;
  readonly dirty: number;
  readonly inUse: number;
  readonly removed: number;
}

export interface WorktreeSessionLog {
  readonly projectId: string;
  readonly sessionFilter: string | null;
  readonly summary: WorktreeLogSummary;
  readonly sessions: readonly WorktreeLogSessionGroup[];
  readonly projectEntries: readonly WorktreeLogEntry[];
}

export interface WorktreeDispositionInput {
  readonly presentOnDisk: boolean;
  readonly dirty: boolean;
  readonly unmerged: boolean;
  readonly activeSessionCount: number;
}

export function classifyWorktreeDisposition(input: WorktreeDispositionInput): WorktreeLogDisposition {
  if (!input.presentOnDisk) return WorktreeLogDisposition.Removed;
  if (input.unmerged) return WorktreeLogDisposition.Unmerged;
  if (input.dirty) return WorktreeLogDisposition.Dirty;
  if (input.activeSessionCount > 0) return WorktreeLogDisposition.InUse;
  return WorktreeLogDisposition.MergedClean;
}

export function workspaceNameFromChildId(projectId: string, childId: string): string {
  const prefix = `${projectId}/`;
  return childId.startsWith(prefix) ? childId.slice(prefix.length) : childId;
}

const isoOf = (date: Date | null): string | null => (date === null ? null : date.toISOString());

const earlierIso = (a: string | null, b: string | null): string | null => {
  if (a === null) return b;
  if (b === null) return a;
  return a <= b ? a : b;
};

const laterIso = (a: string | null, b: string | null): string | null => {
  if (a === null) return b;
  if (b === null) return a;
  return a >= b ? a : b;
};

type RawCheckout = { readonly repo: string; readonly path: string; readonly branch: string | null; readonly branchCreated: boolean };

interface MergedLineage {
  readonly workspace: string;
  readonly parentKind: LineageKind;
  readonly parentId: string;
  origin: LineageOrigin;
  createdBy: string;
  createdAt: string | null;
  updatedAt: string | null;
  readonly checkoutsByKey: Map<string, RawCheckout>;
}

export function buildWorktreeSessionLog(input: {
  readonly projectId: string;
  readonly lineage: readonly LineageRecord[];
  readonly workspaces: readonly WorkspaceState[];
  readonly sessionsById: ReadonlyMap<string, WorktreeLogSessionInfo>;
  readonly sessionFilter?: string | undefined;
}): WorktreeSessionLog {
  const { projectId, lineage, workspaces, sessionsById, sessionFilter } = input;
  const liveByName = new Map(workspaces.map((ws) => [ws.name, ws]));
  const merged = new Map<string, MergedLineage>();

  for (const row of lineage) {
    if (row.childKind !== LineageKind.TaskFolder) continue;
    if (sessionFilter !== undefined && (row.parentKind !== LineageKind.Session || row.parentId !== sessionFilter)) {
      continue;
    }
    const workspace = workspaceNameFromChildId(projectId, row.childId);
    const key = `${row.parentKind}\0${row.parentId}\0${workspace}`;
    const at = isoOf(row.createdAt);
    const existing = merged.get(key);
    if (existing === undefined) {
      const checkoutsByKey = new Map<string, RawCheckout>();
      for (const co of row.checkouts ?? []) {
        checkoutsByKey.set(`${co.repo}\0${co.path}`, co);
      }
      merged.set(key, {
        workspace,
        parentKind: row.parentKind,
        parentId: row.parentId,
        origin: row.origin,
        createdBy: row.createdBy,
        createdAt: at,
        updatedAt: at,
        checkoutsByKey,
      });
    } else {
      existing.createdAt = earlierIso(existing.createdAt, at);
      existing.updatedAt = laterIso(existing.updatedAt, at);
      for (const co of row.checkouts ?? []) {
        const coKey = `${co.repo}\0${co.path}`;
        const prev = existing.checkoutsByKey.get(coKey);
        existing.checkoutsByKey.set(coKey, prev === undefined ? co : { ...co, branchCreated: prev.branchCreated || co.branchCreated, branch: co.branch ?? prev.branch });
      }
    }
  }

  const toEntry = (item: MergedLineage): WorktreeLogEntry => {
    const live = liveByName.get(item.workspace);
    const liveGitRepos = live?.repos.filter((repo) => repo.worktree) ?? [];
    const presentOnDisk = live !== undefined && (live.repos.some((repo) => repo.present) || liveGitRepos.length > 0);
    const dirty = presentOnDisk && (live?.dirty ?? false);
    const unmerged = presentOnDisk && (live?.unmerged ?? false);
    const activeSessions = live?.sessions ?? [];
    const disposition = classifyWorktreeDisposition({
      presentOnDisk,
      dirty,
      unmerged,
      activeSessionCount: activeSessions.length,
    });
    const safeToClean = disposition === WorktreeLogDisposition.MergedClean;

    const liveByRepo = new Map((live?.repos ?? []).map((repo) => [repo.name, repo]));
    const recordedCheckouts = [...item.checkoutsByKey.values()];
    const seenRepos = new Set<string>();
    const checkouts: WorktreeLogCheckout[] = [];

    for (const co of recordedCheckouts) {
      seenRepos.add(co.repo);
      const liveRepo = liveByRepo.get(co.repo);
      const repoPresent = presentOnDisk && liveRepo?.present === true && liveRepo.worktree;
      checkouts.push({
        repo: co.repo,
        path: liveRepo?.path ?? co.path,
        branch: (repoPresent ? liveRepo?.branch : null) ?? co.branch,
        branchCreated: co.branchCreated,
        present: repoPresent,
        dirty: repoPresent ? liveRepo.dirty : false,
        unmerged: repoPresent ? liveRepo.unmerged : false,
      });
    }
    for (const liveRepo of liveGitRepos) {
      if (seenRepos.has(liveRepo.name)) continue;
      checkouts.push({
        repo: liveRepo.name,
        path: liveRepo.path,
        branch: liveRepo.branch,
        branchCreated: false,
        present: liveRepo.present,
        dirty: liveRepo.dirty,
        unmerged: liveRepo.unmerged,
      });
    }

    return {
      workspace: item.workspace,
      parentKind: item.parentKind,
      parentId: item.parentId,
      origin: item.origin,
      createdBy: item.createdBy,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      presentOnDisk,
      dirty,
      unmerged,
      activeSessions,
      safeToClean,
      disposition,
      checkouts,
    };
  };

  const allEntries = [...merged.values()].map(toEntry);
  const bySession = new Map<string, WorktreeLogEntry[]>();
  const projectEntries: WorktreeLogEntry[] = [];

  for (const entry of allEntries) {
    if (entry.parentKind === LineageKind.Session) {
      const list = bySession.get(entry.parentId) ?? [];
      list.push(entry);
      bySession.set(entry.parentId, list);
    } else {
      projectEntries.push(entry);
    }
  }

  const compareNewestFirst = (a: string | null, b: string | null): number => {
    if (a === b) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return b.localeCompare(a);
  };

  const sessions: WorktreeLogSessionGroup[] = [...bySession.entries()]
    .map(([id, entries]): WorktreeLogSessionGroup => {
      const info = sessionsById.get(id);
      const sorted = [...entries].sort((a, b) => compareNewestFirst(a.createdAt, b.createdAt) || a.workspace.localeCompare(b.workspace));
      let earliest: string | null = null;
      for (const e of sorted) earliest = earlierIso(earliest, e.createdAt);
      return {
        sessionId: id,
        sessionTitle: info?.title ?? null,
        sessionState: info?.state ?? null,
        earliestCreatedAt: earliest,
        entries: sorted,
      };
    })
    .sort((a, b) => compareNewestFirst(a.earliestCreatedAt, b.earliestCreatedAt) || a.sessionId.localeCompare(b.sessionId));

  projectEntries.sort((a, b) => compareNewestFirst(a.createdAt, b.createdAt) || a.workspace.localeCompare(b.workspace));

  // Count summary across distinct workspaces in the log (so a workspace logged under two parents isn't double-counted for disk disposition, or count distinct workspaces).
  const distinctByWorkspace = new Map<string, WorktreeLogDisposition>();
  for (const entry of allEntries) {
    if (!distinctByWorkspace.has(entry.workspace)) {
      distinctByWorkspace.set(entry.workspace, entry.disposition);
    }
  }
  let presentCount = 0;
  let mergedClean = 0;
  let unmerged = 0;
  let dirty = 0;
  let inUse = 0;
  let removed = 0;
  for (const disp of distinctByWorkspace.values()) {
    switch (disp) {
      case WorktreeLogDisposition.MergedClean:
        presentCount += 1;
        mergedClean += 1;
        break;
      case WorktreeLogDisposition.Unmerged:
        presentCount += 1;
        unmerged += 1;
        break;
      case WorktreeLogDisposition.Dirty:
        presentCount += 1;
        dirty += 1;
        break;
      case WorktreeLogDisposition.InUse:
        presentCount += 1;
        inUse += 1;
        break;
      case WorktreeLogDisposition.Removed:
        removed += 1;
        break;
    }
  }

  return {
    projectId,
    sessionFilter: sessionFilter ?? null,
    summary: {
      totalLogged: distinctByWorkspace.size,
      presentOnDisk: presentCount,
      mergedClean,
      unmerged,
      dirty,
      inUse,
      removed,
    },
    sessions,
    projectEntries,
  };
}

export interface WorktreePruneCandidate {
  readonly name: string;
  readonly branch: string | null;
  readonly dirty: boolean;
  readonly unmerged: boolean;
  readonly sessions: readonly string[];
}

export interface WorktreePruneSkipped {
  readonly name: string;
  readonly reason: WorktreePruneSkipReason;
  readonly branch: string | null;
  readonly detail?: string | undefined;
}

export interface WorktreePrunePlan {
  readonly eligible: readonly WorktreePruneCandidate[];
  readonly skipped: readonly WorktreePruneSkipped[];
}

export function planWorktreePrune(
  workspaces: readonly WorkspaceState[],
  allowedNames: ReadonlySet<string> | null,
): WorktreePrunePlan {
  const eligible: WorktreePruneCandidate[] = [];
  const skipped: WorktreePruneSkipped[] = [];

  for (const ws of workspaces) {
    if (allowedNames !== null && !allowedNames.has(ws.name)) continue;
    const present = ws.repos.some((repo) => repo.present);
    if (!present) continue;
    const branch = ws.repos.find((repo) => repo.worktree && repo.branch !== null)?.branch ?? ws.repos[0]?.branch ?? null;
    if (ws.sessions.length > 0) {
      skipped.push({ name: ws.name, reason: WorktreePruneSkipReason.InUse, branch });
    } else if (ws.unmerged) {
      skipped.push({ name: ws.name, reason: WorktreePruneSkipReason.Unmerged, branch });
    } else if (ws.dirty) {
      skipped.push({ name: ws.name, reason: WorktreePruneSkipReason.Dirty, branch });
    } else {
      eligible.push({ name: ws.name, branch, dirty: ws.dirty, unmerged: ws.unmerged, sessions: ws.sessions });
    }
  }

  return { eligible, skipped };
}
