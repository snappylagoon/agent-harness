import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";

import type { AgentClient, MethodParams, MethodResult } from "@agent-harness/client-sdk";

import { ProviderId } from "@agent-harness/core/Projects";

import { useClient } from "./ClientProvider";
import type { GitTarget } from "./Git";
import { keys } from "./Query";

export type GitIssuesList = MethodResult<"git.issues.list">;
export type GitIssuesPage = Extract<GitIssuesList, { status: "ok" }>;
export type GitIssuesUnavailable = Extract<GitIssuesList, { status: "unavailable" }>;
export type GitIssue = GitIssuesPage["items"][number];
export type GitIssueRef = GitIssue["ref"];
export type GitIssueDetail = MethodResult<"git.issues.get">;
export type GitIssueComments = MethodResult<"git.issues.comments">;
export type GitIssueComment = GitIssueComments["items"][number];
export type GitIssueCapabilities = GitIssuesPage["capabilities"];
export type GitIssueSource = MethodParams<"git.issues.list">["source"];
/** The filter of a list read (everything but the target and the repo). */
export type GitIssuesFilter = Omit<MethodParams<"git.issues.list">, "target" | "repo">;

export type GitIssuesQueryOptions = { readonly enabled?: boolean; readonly refetchOnWindowFocus?: boolean };

const EMPTY_REF: GitIssueRef = { provider: ProviderId.Github, id: "", key: "" };

export function gitIssuesListQuery(client: AgentClient, target: GitTarget, repo: string | null, filter: GitIssuesFilter = {}, options: GitIssuesQueryOptions = {}) {
  return {
    queryKey: keys.git.issues.listOf(target, repo, filter),
    queryFn: (): Promise<GitIssuesList> => client.git.issues.list({ target, repo: repo ?? "", ...filter }),
    enabled: repo !== null && (options.enabled ?? true),
    refetchOnWindowFocus: options.refetchOnWindowFocus ?? false,
    retry: false,
  } as const;
}

export function gitIssuesGetQuery(client: AgentClient, target: GitTarget, repo: string, ref: GitIssueRef, source?: GitIssueSource, options: GitIssuesQueryOptions = {}) {
  return {
    queryKey: keys.git.issues.getOf(target, repo, source ?? null, ref.id),
    queryFn: (): Promise<GitIssueDetail> => client.git.issues.get({ target, repo, ref, ...(source === undefined ? {} : { source }) }),
    enabled: options.enabled ?? true,
    refetchOnWindowFocus: options.refetchOnWindowFocus ?? false,
    retry: false,
  } as const;
}

export function gitIssuesCommentsQuery(client: AgentClient, target: GitTarget, repo: string, ref: GitIssueRef, source?: GitIssueSource, cursor?: string, options: GitIssuesQueryOptions = {}) {
  return {
    queryKey: keys.git.issues.commentsOf(target, repo, source ?? null, ref.id, cursor ?? null),
    queryFn: (): Promise<GitIssueComments> => client.git.issues.comments({ target, repo, ref, ...(source === undefined ? {} : { source }), ...(cursor === undefined ? {} : { cursor }) }),
    enabled: options.enabled ?? true,
    refetchOnWindowFocus: options.refetchOnWindowFocus ?? false,
    retry: false,
  } as const;
}

/** One page of the issues of the tracker of a repo. A new filter is a new query. */
export function useGitIssuesList(target: GitTarget | null, repo: string | null, filter: GitIssuesFilter = {}, options: GitIssuesQueryOptions = {}): UseQueryResult<GitIssuesList> {
  const client = useClient();
  return useQuery(gitIssuesListQuery(client, target ?? { sessionId: "" }, repo, filter, { ...options, enabled: target !== null && (options.enabled ?? true) }));
}

export function useGitIssue(target: GitTarget | null, repo: string | null, ref: GitIssueRef | null, source?: GitIssueSource, options: GitIssuesQueryOptions = {}): UseQueryResult<GitIssueDetail> {
  const client = useClient();
  return useQuery(gitIssuesGetQuery(client, target ?? { sessionId: "" }, repo ?? "", ref ?? EMPTY_REF, source, { ...options, enabled: target !== null && repo !== null && ref !== null && (options.enabled ?? true) }));
}

export function useGitIssueComments(target: GitTarget | null, repo: string | null, ref: GitIssueRef | null, source?: GitIssueSource, cursor?: string, options: GitIssuesQueryOptions = {}): UseQueryResult<GitIssueComments> {
  const client = useClient();
  return useQuery(gitIssuesCommentsQuery(client, target ?? { sessionId: "" }, repo ?? "", ref ?? EMPTY_REF, source, cursor, { ...options, enabled: target !== null && repo !== null && ref !== null && (options.enabled ?? true) }));
}
