/** Git helpers of `ProjectWorkspaceService.recreate`: the branch a vanished task folder had, and the prune of its stale entry. */

import { resolve } from "node:path";

import { listWorktrees, sanitizeBranchName } from "@agent-harness/plugin-projects";
import type { GitRunner } from "@agent-harness/plugin-projects";

const same = (a: string, b: string): boolean => resolve(a).replace(/\\/g, "/").toLowerCase() === resolve(b).replace(/\\/g, "/").toLowerCase();

/**
 * What git knows of a task folder of one repo, read before any prune (a vanished folder is a prunable entry): the branch git
 * recorded for `dest`, else the sanitised name when a branch of that name exists, else null.
 */
export function recordedBranch(git: GitRunner, gitRoot: string, dest: string, name: string): string | null {
  const entry = listWorktrees(gitRoot, git).find((one) => same(one.path, dest));
  if (entry?.branch) return entry.branch;
  const wanted = sanitizeBranchName(name);
  try {
    git(["show-ref", "--verify", "--quiet", `refs/heads/${wanted}`], gitRoot);
    return wanted;
  } catch {
    return null;
  }
}

/** Drops the stale worktree entries of a repo, so that the branch can be checked out again. */
export function pruneWorktrees(git: GitRunner, gitRoot: string): void {
  git(["worktree", "prune"], gitRoot);
}
