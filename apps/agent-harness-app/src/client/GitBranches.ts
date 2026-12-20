import { AgentError, CLIENT_ERROR_CODES } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";


export type GitBranchRow = { readonly name: string; readonly current: boolean;  readonly checkedOutIn: string | null };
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

export function gitBranchesApi(client: AgentClient): GitBranchesApi {
  const found = (client as unknown as { sessions: { branches?: GitBranchesApi } }).sessions.branches;
  return found ?? { list: refuseUnsupported, switch: refuseUnsupported };
}

export function projectGitBranchesApi(client: AgentClient): ProjectGitBranchesApi {
  const found = (client as unknown as { projects: { branches?: ProjectGitBranchesApi } }).projects.branches;
  return found ?? { list: refuseUnsupported, switch: refuseUnsupported };
}
