import { TaskFolderErrorReason } from "@agent-harness/core";

import { runGitAsync } from "./GitAsync";
import type { GitRunnerLike } from "./GitAsync";
import { resolveRef } from "./WorktreeBase";
import { listWorktrees } from "./Worktrees";

export type BranchDeleteOutcome = { readonly deleted: true } | { readonly kept: true; readonly reason: TaskFolderErrorReason };

export interface IBranchDeleteOptions {
  readonly defaultBranch?: string | null;
}

async function tryGit(repoPath: string, args: readonly string[], git: GitRunnerLike): Promise<string | null> {
  try {
    return (await git(args, repoPath)).trim();
  } catch {
    return null;
  }
}

export async function branchTip(repoPath: string, branch: string, git: GitRunnerLike = runGitAsync): Promise<string | null> {
  const out = await tryGit(repoPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`], git);
  return out === null || out === "" ? null : out;
}

export async function deleteBranchIfMerged(
  repoPath: string,
  branch: string | null,
  expectedOid: string | null,
  git: GitRunnerLike = runGitAsync,
  options: IBranchDeleteOptions = {},
): Promise<BranchDeleteOutcome> {
  if (branch === null) return { kept: true, reason: TaskFolderErrorReason.DetachedHead };
  const tip = await branchTip(repoPath, branch, git);
  if (tip === null) return { deleted: true };
  if (expectedOid === null || tip !== expectedOid) return { kept: true, reason: TaskFolderErrorReason.HeadMoved };
  if ((await listWorktrees(repoPath, git)).some((entry) => entry.branch === branch && !entry.prunable)) return { kept: true, reason: TaskFolderErrorReason.InUse };
  const recorded = await tryGit(repoPath, ["config", "--get", `branch.${branch}.base`], git);
  const fallback = options.defaultBranch ?? null;
  const targets = [recorded, fallback].filter((ref): ref is string => ref !== null && ref !== "");
  let target: string | null = null;
  for (const ref of targets) {
    target = await resolveRef(repoPath, ref, git);
    if (target !== null) break;
  }
  if (target === null) return { kept: true, reason: TaskFolderErrorReason.BaseMissing };
  if ((await tryGit(repoPath, ["merge-base", "--is-ancestor", tip, target], git)) === null) {
    return { kept: true, reason: TaskFolderErrorReason.Unmerged };
  }
  try {
    await git(["update-ref", "-d", `refs/heads/${branch}`, tip], repoPath);
  } catch {
    return { kept: true, reason: TaskFolderErrorReason.HeadMoved };
  }
  await tryGit(repoPath, ["config", "--remove-section", `branch.${branch}`], git);
  return { deleted: true };
}
