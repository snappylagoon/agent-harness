
import { resolve } from "node:path";

import { listWorktrees, sanitizeBranchName } from "@agent-harness/plugin-projects";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";

const same = (a: string, b: string): boolean => resolve(a).replace(/\\/g, "/").toLowerCase() === resolve(b).replace(/\\/g, "/").toLowerCase();

export async function recordedBranch(git: GitRunnerLike, gitRoot: string, dest: string, name: string): Promise<string | null> {
  const entry = (await listWorktrees(gitRoot, git)).find((one) => same(one.path, dest));
  if (entry?.branch) return entry.branch;
  const wanted = sanitizeBranchName(name);
  try {
    await git(["show-ref", "--verify", "--quiet", `refs/heads/${wanted}`], gitRoot);
    return wanted;
  } catch {
    return null;
  }
}

export async function pruneWorktrees(git: GitRunnerLike, gitRoot: string): Promise<void> {
  await git(["worktree", "prune"], gitRoot);
}
