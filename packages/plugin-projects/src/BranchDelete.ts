import { TaskFolderErrorReason } from "@agent-harness/core";

import { runGit } from "./Git";
import type { GitRunner } from "./Git";
import { resolveRef } from "./WorktreeBase";
import { listWorktrees } from "./Worktrees";

export type BranchDeleteOutcome = { readonly deleted: true } | { readonly kept: true; readonly reason: TaskFolderErrorReason };

export interface IBranchDeleteOptions {
  readonly defaultBranch?: string | null;
}

function tryGit(repoPath: string, args: readonly string[], git: GitRunner): string | null {
  try {
    return git(args, repoPath).trim();
  } catch {
    return null;
  }
}

export function branchTip(repoPath: string, branch: string, git: GitRunner = runGit): string | null {
  const out = tryGit(repoPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`], git);
  return out === null || out === "" ? null : out;
}

export function deleteBranchIfMerged(
  repoPath: string,
  branch: string | null,
  expectedOid: string | null,
  git: GitRunner = runGit,
  options: IBranchDeleteOptions = {},
): BranchDeleteOutcome {
  if (branch === null) return { kept: true, reason: TaskFolderErrorReason.DetachedHead };
  const tip = branchTip(repoPath, branch, git);
  if (tip === null) return { deleted: true };
  if (expectedOid === null || tip !== expectedOid) return { kept: true, reason: TaskFolderErrorReason.HeadMoved };
  if (listWorktrees(repoPath, git).some((entry) => entry.branch === branch && !entry.prunable)) return { kept: true, reason: TaskFolderErrorReason.InUse };
  const recorded = tryGit(repoPath, ["config", "--get", `branch.${branch}.base`], git);
  const fallback = options.defaultBranch ?? null;
  const targets = [recorded, fallback].filter((ref): ref is string => ref !== null && ref !== "");
  let target: string | null = null;
  for (const ref of targets) {
    target = resolveRef(repoPath, ref, git);
    if (target !== null) break;
  }
  if (target === null) return { kept: true, reason: TaskFolderErrorReason.BaseMissing };
  if (tryGit(repoPath, ["merge-base", "--is-ancestor", tip, target], git) === null) {
    return { kept: true, reason: TaskFolderErrorReason.Unmerged };
  }
  try {
    git(["update-ref", "-d", `refs/heads/${branch}`, tip], repoPath);
  } catch {
    return { kept: true, reason: TaskFolderErrorReason.HeadMoved };
  }
  tryGit(repoPath, ["config", "--remove-section", `branch.${branch}`], git);
  return { deleted: true };
}
