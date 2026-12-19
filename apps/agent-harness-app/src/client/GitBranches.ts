import { AgentError, CLIENT_ERROR_CODES } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";

// The two host methods of the branch picker, typed here until the protocol registry has them (`sessions.branches.list` and `sessions.branches.switch`, in the SDK's
// camelCase). When the protocol adds them the generated `client.sessions.branches.*` has the same shape: delete these types and read `MethodResult` instead.

export type GitBranchRow = { readonly name: string; readonly current: boolean; /** The path of the worktree that holds the branch, when it is another one. */ readonly checkedOutIn: string | null };
export type GitRepoBranches = { readonly path: string; readonly current: string | null; readonly dirty: boolean; readonly branches: readonly GitBranchRow[] };
export type GitBranchList = { readonly repos: readonly GitRepoBranches[] };

export type GitBranchesApi = {
  list(params: { sessionId: string }): Promise<GitBranchList>;
  switch(params: { sessionId: string; repo: string; branch: string }): Promise<GitRepoBranches>;
};

export type ProjectGitBranchesApi = {
  list(params: { projectId: string; workspace?: string }): Promise<GitBranchList>;
  switch(params: { projectId: string; workspace?: string; repo: string; branch: string }): Promise<GitRepoBranches>;
};

const refuseUnsupported = (): Promise<never> => Promise.reject(new AgentError({ code: CLIENT_ERROR_CODES.unsupported, message: "This engine cannot list branches" }));

/** The session branch methods of a client; a client that has none (a host older than the picker) answers `unsupported`. */
export function gitBranchesApi(client: AgentClient): GitBranchesApi {
  const found = (client as unknown as { sessions: { branches?: GitBranchesApi } }).sessions.branches;
  return found ?? { list: refuseUnsupported, switch: refuseUnsupported };
}

/** The project branch methods of a client; a client that has none (a host older than the project picker) answers `unsupported`. */
export function projectGitBranchesApi(client: AgentClient): ProjectGitBranchesApi {
  const found = (client as unknown as { projects: { branches?: ProjectGitBranchesApi } }).projects.branches;
  return found ?? { list: refuseUnsupported, switch: refuseUnsupported };
}
