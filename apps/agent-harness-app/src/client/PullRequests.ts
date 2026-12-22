import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";

import type { AgentClient, MethodParams, MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "./ClientProvider";
import type { GitTarget } from "./Git";
import { keys } from "./Query";

export type GitPrCurrent = MethodResult<"git.pr.current">;
export type GitPr = Extract<GitPrCurrent, { status: "ok" }>["pr"];
export type GitPrUnavailableReason = Extract<GitPrCurrent, { status: "unavailable" }>["reason"];
export type GitPrChecks = MethodResult<"git.pr.checks">;
export type GitPrCheck = GitPrChecks["checks"][number];
export type GitPrComments = MethodResult<"git.pr.comments">;
export type GitPrThread = GitPrComments["threads"][number];
export type GitPrComment = GitPrThread["comments"][number];
export type GitPrMergeMethod = MethodParams<"git.pr.merge">["method"];

export type GitPrQueryOptions = { readonly enabled?: boolean; readonly refetchOnWindowFocus?: boolean };

export function gitPrCurrentQuery(client: AgentClient, target: GitTarget, repo: string | null, options: GitPrQueryOptions = {}) {
  return {
    queryKey: keys.git.pr.currentOf(target, repo),
    queryFn: (): Promise<GitPrCurrent> => client.git.pr.current({ target, repo: repo ?? "" }),
    enabled: repo !== null && (options.enabled ?? true),
    refetchOnWindowFocus: options.refetchOnWindowFocus ?? false,
    retry: false,
  } as const;
}

export function gitPrChecksQuery(client: AgentClient, target: GitTarget, repo: string, prNumber: number, options: GitPrQueryOptions = {}) {
  return {
    queryKey: keys.git.pr.checksOf(target, repo, prNumber),
    queryFn: (): Promise<GitPrChecks> => client.git.pr.checks({ target, repo, prNumber }),
    enabled: options.enabled ?? true,
    refetchOnWindowFocus: options.refetchOnWindowFocus ?? false,
    retry: false,
  } as const;
}

export function gitPrCommentsQuery(client: AgentClient, target: GitTarget, repo: string, prNumber: number, options: GitPrQueryOptions = {}) {
  return {
    queryKey: keys.git.pr.commentsOf(target, repo, prNumber),
    queryFn: (): Promise<GitPrComments> => client.git.pr.comments({ target, repo, prNumber }),
    enabled: options.enabled ?? true,
    refetchOnWindowFocus: options.refetchOnWindowFocus ?? false,
    retry: false,
  } as const;
}

/** The pull request of the branch of a repo. Pass `refetchOnWindowFocus: true` for the visible PR tab. */
export function useGitPrCurrent(target: GitTarget | null, repo: string | null, options: GitPrQueryOptions = {}): UseQueryResult<GitPrCurrent> {
  const client = useClient();
  return useQuery(gitPrCurrentQuery(client, target ?? { sessionId: "" }, repo, { ...options, enabled: target !== null && (options.enabled ?? true) }));
}

export function useGitPrChecks(target: GitTarget | null, repo: string | null, prNumber: number | null, options: GitPrQueryOptions = {}): UseQueryResult<GitPrChecks> {
  const client = useClient();
  return useQuery(gitPrChecksQuery(client, target ?? { sessionId: "" }, repo ?? "", prNumber ?? 0, { ...options, enabled: target !== null && repo !== null && prNumber !== null && (options.enabled ?? true) }));
}

export function useGitPrComments(target: GitTarget | null, repo: string | null, prNumber: number | null, options: GitPrQueryOptions = {}): UseQueryResult<GitPrComments> {
  const client = useClient();
  return useQuery(gitPrCommentsQuery(client, target ?? { sessionId: "" }, repo ?? "", prNumber ?? 0, { ...options, enabled: target !== null && repo !== null && prNumber !== null && (options.enabled ?? true) }));
}

/** The mutations of the PR tab. Merge, create and update publish `git.working_tree_changed`; a comment or thread change is a plain refetch by the caller. */
export function gitPrActions(client: AgentClient, target: GitTarget, repo: string) {
  return {
    create: (input: { readonly title: string; readonly body: string; readonly base?: string; readonly draft?: boolean }) => client.git.pr.create({ target, repo, ...input }),
    updateBranch: (prNumber: number) => client.git.pr.updateBranch({ target, repo, prNumber }),
    merge: (prNumber: number, method: GitPrMergeMethod, deleteBranch = false) => client.git.pr.merge({ target, repo, prNumber, method, deleteBranch }),
    comment: (prNumber: number, body: string, replyToThreadId?: string) => client.git.pr.comment({ target, repo, prNumber, body, ...(replyToThreadId === undefined ? {} : { replyToThreadId }) }),
    resolveThread: (prNumber: number, threadId: string, resolved: boolean) => client.git.pr.resolveThread({ target, repo, prNumber, threadId, resolved }),
  };
}
