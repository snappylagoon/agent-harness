import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AgentError } from "@agent-harness/client-sdk";
import type { AgentClient, MethodResult } from "@agent-harness/client-sdk";
import { Failure, fail } from "@agent-harness/client-sdk/testing";

import type { GitBranchList, GitBranchesApi, GitRepoBranches, ProjectGitBranchesApi } from "../client/GitBranches";
import type { DemoContext } from "./Context";


export const DEMO_BRANCHES: readonly string[] = ["main", "dev", "feature/search", "feature/a-very-long-branch-name-for-the-width-proof"];
export const DEMO_HELD_BRANCH = "hotfix/held";
export const demoHeldPath = (repoPath: string): string => `${repoPath}-worktrees/hotfix`;

const isDirty = (workspace: string | null): boolean => workspace !== null && workspace.startsWith("dirty-");

export function createGitBranches(context: DemoContext): { script: GitBranchesApi; projectScript: ProjectGitBranchesApi; attach(client: AgentClient): void } {
  const reposOf = (sessionId: string) => context.gitReposOf?.(sessionId) ?? [];
  const projectReposOf = (projectId: string, workspace?: string) => context.projectGitReposOf?.(projectId, workspace) ?? [];
  const historyOf = (repos: readonly { path: string; branch: string | null }[]): MethodResult<"sessions.branches.history"> => ({
    repos: repos.map((repo) => ({
      path: repo.path, branch: repo.branch,
      commits: [{
        id: "5c24d10000000000000000000000000000000001", parentIds: [],
        subject: "Initialize workspace", author: "Demo", committedAt: "2026-01-01T10:00:00.000Z",
      }],
    })),
  });
  const history = async ({ sessionId }: { sessionId: string }): Promise<MethodResult<"sessions.branches.history">> => historyOf(reposOf(sessionId));
  const projectHistory = async ({ projectId, workspace }: { projectId: string; workspace?: string }): Promise<MethodResult<"projects.branches.history">> => historyOf(projectReposOf(projectId, workspace));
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
    history: projectHistory,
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
      (client as unknown as { sessions: { branches: GitBranchesApi & { history: typeof history } } }).sessions.branches = {
        list: asCall(script.list), switch: asCall(script.switch), history: asCall(history),
      };
      (client as unknown as { projects: { branches: ProjectGitBranchesApi } }).projects.branches = { list: asCall(projectScript.list), history: asCall(projectScript.history), switch: asCall(projectScript.switch) };
    },
  };
}
