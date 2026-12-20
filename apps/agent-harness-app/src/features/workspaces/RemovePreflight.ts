import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { taskFolderReasonOf } from "@agent-harness/core/TaskFolderErrorReasons";
import { TaskFolderErrorReason } from "@agent-harness/protocol/TaskFolderErrorReason";

import { TASK_FOLDER_REASON_MESSAGES } from "./WorkspaceMessages";

export interface RemoveItem {
  readonly name: string;
  readonly sessions: readonly string[];
  readonly repos: readonly { readonly name: string; readonly branch: string | null; readonly dirty: boolean; readonly unmerged?: boolean }[];
  readonly dirty?: boolean;
  readonly unmerged?: boolean;
}

export const RemoveBlockerKind = {
  Dirty: "dirty",
  Unmerged: "unmerged",
  InUse: "in_use",
  AtRisk: "at_risk",
  Protected: "protected",
} as const;
export type RemoveBlockerKind = (typeof RemoveBlockerKind)[keyof typeof RemoveBlockerKind];

export interface RemoveBlocker {
  readonly kind: RemoveBlockerKind;
  readonly repo: string | null;
  readonly text: string;
  readonly files: readonly string[];
}

export interface RemoveFailure {
  readonly code?: string;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>> | null;
}

export interface RemoveOffer {
  readonly canForce: boolean;
  readonly forceNeeded: boolean;
  readonly blockers: readonly RemoveBlocker[];
}

export function atRiskOf(failure: RemoveFailure | null): { repo: string; files: string[] }[] {
  const raw = failure?.details?.atRisk;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { repo, files } = entry as { repo?: unknown; files?: unknown };
    if (typeof repo !== "string" || !Array.isArray(files)) return [];
    return [{ repo, files: files.filter((file): file is string => typeof file === "string") }];
  });
}

export function removeOffer(item: RemoveItem, failure: RemoveFailure | null = null): RemoveOffer {
  const blockers: RemoveBlocker[] = [];
  for (const repo of item.repos) {
    if (repo.dirty) blockers.push({ kind: RemoveBlockerKind.Dirty, repo: repo.name, text: `${repo.name}: uncommitted changes`, files: [] });
  }
  for (const repo of item.repos) {
    if (repo.unmerged === true) blockers.push({ kind: RemoveBlockerKind.Unmerged, repo: repo.name, text: `${repo.name}: commits no other branch has`, files: [] });
  }
  const reason = taskFolderReasonOf(failure?.code);
  const inUse = item.sessions.length > 0 || reason === TaskFolderErrorReason.InUse;
  const isProtected = reason === TaskFolderErrorReason.ProtectedPath;
  if (inUse) blockers.push({ kind: RemoveBlockerKind.InUse, repo: null, text: TASK_FOLDER_REASON_MESSAGES[TaskFolderErrorReason.InUse], files: [] });
  if (isProtected) blockers.push({ kind: RemoveBlockerKind.Protected, repo: null, text: TASK_FOLDER_REASON_MESSAGES[TaskFolderErrorReason.ProtectedPath], files: [] });
  if (failure?.code === AiErrorCode.WorktreeAtRisk) {
    const atRisk = atRiskOf(failure);
    if (atRisk.length === 0) blockers.push({ kind: RemoveBlockerKind.AtRisk, repo: null, text: failure.message, files: [] });
    for (const entry of atRisk) blockers.push({ kind: RemoveBlockerKind.AtRisk, repo: entry.repo, text: `${entry.repo}: ignored files with no copy`, files: entry.files });
  }
  const canForce = !inUse && !isProtected;
  const forceNeeded = blockers.some((blocker) => blocker.kind !== RemoveBlockerKind.InUse && blocker.kind !== RemoveBlockerKind.Protected);
  return { canForce, forceNeeded, blockers };
}

export interface RemoveParams {
  readonly projectId: string;
  readonly name: string;
  readonly force?: boolean;
}

export function removeParams(projectId: string, name: string, force: boolean): RemoveParams {
  return { projectId, name, ...(force ? { force: true } : {}) };
}

export type BranchOutcomeLike = { readonly name: string | null; readonly deleted: true } | { readonly name: string | null; readonly kept: true; readonly reason: TaskFolderErrorReason };

export function branchOutcomeLines(repos: readonly { readonly repo: string; readonly branch: BranchOutcomeLike }[]): string[] {
  return repos.map(({ repo, branch }) => {
    const label = branch.name === null ? repo : `${repo} (${branch.name})`;
    return "deleted" in branch ? `${label}: branch deleted` : `${label}: branch kept: ${TASK_FOLDER_REASON_MESSAGES[branch.reason]}`;
  });
}
