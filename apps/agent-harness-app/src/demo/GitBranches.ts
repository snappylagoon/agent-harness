import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { Failure, fail } from "@agent-harness/client-sdk/testing";

import type { GitBranchList, GitBranchesApi, GitRepoBranches, ProjectGitBranchesApi } from "../client/GitBranches";
import type { DemoContext } from "./Context";

// The git branches of the demo world (`sessions.branches.*` and `projects.branches.*`): a fixed table of branches per repo, one of them held by another worktree, and the
// real rules of a switch (a turn running, a branch that is gone, a branch another worktree holds, a dirty folder). The branch a repo is on lives with the project part
// (`context.gitReposOf`, `context.setGitBranch`, `context.projectGitReposOf`, `context.setProjectGitBranch`), so the rest of the demo (workspace status, the next turn's separators) sees the switch. Nothing is read from a disk.

export const DEMO_BRANCHES: readonly string[] = ["main", "dev", "feature/search", "feature/a-very-long-branch-name-for-the-width-proof"];
/** The branch every demo repo has checked out in another worktree. */
export const DEMO_HELD_BRANCH = "hotfix/held";
export const demoHeldPath = (repoPath: string): string => `${repoPath}-worktrees/hotfix`;

// a task folder named dirty-* has uncommitted changes (the same rule as `workspaces.remove`)
const isDirty = (workspace: string | null): boolean => workspace !== null && workspace.startsWith("dirty-");

export function createGitBranches(context: DemoContext): { script: GitBranchesApi; projectScript: ProjectGitBranchesApi; attach(client: AgentClient): void } {
  const reposOf = (sessionId: string) => context.gitReposOf?.(sessionId) ?? [];
  const projectReposOf = (projectId: string, workspace?: string) => context.projectGitReposOf?.(projectId, workspace) ?? [];
  const entry = (repo: { path: string; branch: string | null; workspace: string | null }): GitRepoBranches => {
    const names = [...DEMO_BRANCHES, ...(repo.branch === null || DEMO_BRANCHES.includes(repo.branch) ? [] : [repo.branch])];
    return {
      path: repo.path,
      current: repo.branch,
      dirty: isDirty(repo.workspace),
      branches: [...names.map((name) => ({ name, current: name === repo.branch, checkedOutIn: null })), { name: DEMO_HELD_BRANCH, current: false, checkedOutIn: demoHeldPath(repo.path) }],
    };
  };
  const checkAndSwitch = (repo: { path: string; branch: string | null; workspace: string | null } | undefined, path: string, branch: string, apply: () => void): GitRepoBranches => {
    if (repo === undefined) throw fail(AiErrorCode.InvalidInput, `No repo ${path}`);
    const target = entry(repo).branches.find((one) => one.name === branch);
    if (target === undefined) throw fail(AiErrorCode.BranchNotFound, `No branch ${branch}`);
    if (target.current) return entry(repo);
    if (target.checkedOutIn !== null) throw fail(AiErrorCode.BranchCheckedOutElsewhere, `${branch} is checked out in ${target.checkedOutIn}`, { path: target.checkedOutIn });
    if (isDirty(repo.workspace)) throw fail(AiErrorCode.WorkingTreeDirty, "The working tree has uncommitted changes");
    apply();
    return entry({ ...repo, branch });
  };
  const script: GitBranchesApi = {
    list: async ({ sessionId }): Promise<GitBranchList> => ({ repos: reposOf(sessionId).map(entry) }),
    switch: async ({ sessionId, repo: path, branch }): Promise<GitRepoBranches> => {
      const repo = reposOf(sessionId).find((one) => one.path === path);
      if (repo === undefined) throw fail(AiErrorCode.BranchNotFound, `No repo ${path} in the session`);
      if ([...context.turns.values()].some((turn) => turn.sessionId === sessionId && !turn.ended)) throw fail(AiErrorCode.SwitchBusy, "A turn is running in this session");
      return checkAndSwitch(repo, path, branch, () => context.setGitBranch?.(sessionId, path, branch));
    },
  };
  const projectScript: ProjectGitBranchesApi = {
    list: async ({ projectId, workspace }): Promise<GitBranchList> => ({ repos: projectReposOf(projectId, workspace).map(entry) }),
    switch: async ({ projectId, workspace, repo: path, branch }): Promise<GitRepoBranches> => {
      const repo = projectReposOf(projectId, workspace).find((one) => one.path === path);
      return checkAndSwitch(repo, path, branch, () => context.setProjectGitBranch?.(projectId, workspace, path, branch));
    },
  };
  const asCall = <P, R>(handler: (params: P) => Promise<R>) => async (params: P): Promise<R> => {
    try {
      return await handler(params);
    } catch (error) {
      throw error instanceof Failure ? new AgentError({ code: error.code, message: error.message, details: error.details }) : error;
    }
  };
  return {
    script,
    projectScript,
    attach: (client) => {
      (client as unknown as { sessions: { branches: GitBranchesApi } }).sessions.branches = { list: asCall(script.list), switch: asCall(script.switch) };
      (client as unknown as { projects: { branches: ProjectGitBranchesApi } }).projects.branches = { list: asCall(projectScript.list), switch: asCall(projectScript.switch) };
    },
  };
}
