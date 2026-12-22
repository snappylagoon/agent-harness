import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";

import type { AgentClient, MethodParams, MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "./ClientProvider";
import { keys } from "./Query";


export type GitTarget = MethodParams<"git.status">["target"];
export type GitStatus = MethodResult<"git.status">;
export type GitRepoStatus = GitStatus["repos"][number];
export type GitFile = GitRepoStatus["files"][number];
export type GitDiff = MethodResult<"git.diff">;
export type GitDiffScope = MethodParams<"git.diff">["scope"];
export type GitSyncAction = MethodParams<"git.sync">["action"];

export type GitQueryOptions = { readonly enabled?: boolean; readonly refetchOnWindowFocus?: boolean };

export function gitStatusQuery(client: AgentClient, target: GitTarget, repo: string | null, options: GitQueryOptions = {}) {
  return {
    queryKey: keys.git.statusOf(target, repo),
    queryFn: (): Promise<GitStatus> => client.git.status({ target, ...(repo === null ? {} : { repo }) }),
    enabled: options.enabled ?? true,
    refetchOnWindowFocus: options.refetchOnWindowFocus ?? false,
    retry: false,
  } as const;
}

export function gitDiffQuery(client: AgentClient, target: GitTarget, repo: string, scope: GitDiffScope, path: string | null, options: GitQueryOptions = {}) {
  return {
    queryKey: keys.git.diffOf(target, repo, scope, path),
    queryFn: (): Promise<GitDiff> => client.git.diff({ target, repo, scope, ...(path === null ? {} : { path }) }),
    enabled: options.enabled ?? true,
    retry: false,
  } as const;
}

/** The working tree of a target. Pass `refetchOnWindowFocus: true` for the visible Changes tab: a person may edit files outside the app. */
export function useGitStatus(target: GitTarget | null, repo: string | null = null, options: GitQueryOptions = {}): UseQueryResult<GitStatus> {
  const client = useClient();
  return useQuery(gitStatusQuery(client, target ?? { sessionId: "" }, repo, { ...options, enabled: target !== null && (options.enabled ?? true) }));
}

export function useGitDiff(target: GitTarget | null, repo: string | null, scope: GitDiffScope, path: string | null, options: GitQueryOptions = {}): UseQueryResult<GitDiff> {
  const client = useClient();
  return useQuery(gitDiffQuery(client, target ?? { sessionId: "" }, repo ?? "", scope, path, { ...options, enabled: target !== null && repo !== null && (options.enabled ?? true) }));
}

/** The mutations of the Changes tab. The host publishes `git.working_tree_changed`, so the callers need not invalidate by hand. */
export function gitActions(client: AgentClient, target: GitTarget, repo: string) {
  return {
    stage: (paths?: readonly string[]) => client.git.stage({ target, repo, ...(paths === undefined ? {} : { paths: [...paths] }) }),
    unstage: (paths?: readonly string[]) => client.git.unstage({ target, repo, ...(paths === undefined ? {} : { paths: [...paths] }) }),
    discard: (paths: readonly string[], includeUntracked = false) => client.git.discard({ target, repo, paths: [...paths], includeUntracked }),
    commit: (message: string, options: { readonly amend?: boolean; readonly stageAll?: boolean } = {}) => client.git.commit({ target, repo, message, ...options }),
    sync: (action: GitSyncAction, setUpstream = false) => client.git.sync({ target, repo, action, setUpstream }),
    createBranch: (name: string, options: { readonly base?: string; readonly checkout?: boolean } = {}) => client.git.branches.create({ target, repo, name, ...options }),
    commitMessage: (scope: "staged" | "all" = "staged") => client.git.commitMessage({ target, repo, scope }),
  };
}
