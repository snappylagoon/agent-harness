
import { resolve } from "node:path";

import { listWorktrees, sanitizeBranchName } from "@agent-harness/plugin-projects";
import type { GitRunner } from "@agent-harness/plugin-projects";

const same = (a: string, b: string): boolean => resolve(a).replace(/\\/g, "/").toLowerCase() === resolve(b).replace(/\\/g, "/").toLowerCase();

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

export function pruneWorktrees(git: GitRunner, gitRoot: string): void {
  git(["worktree", "prune"], gitRoot);
}
