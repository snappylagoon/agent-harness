import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import type { UseQueryResult } from "@tanstack/react-query";

import type { AgentClient, MethodParams, MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "./ClientProvider";
import type { GitTarget } from "./Git";
import { keys } from "./Query";

export type GitPrCurrent = MethodResult<"git.pr.current">;
export type GitPr = Extract<GitPrCurrent, { status: "ok" }>["pr"];
export type GitPrUnavailableReason = Extract<GitPrCurrent, { status: "unavailable" }>["reason"];
/** The one read of the PR tab: the pull request with its full counts, the checks and the threads. */
export type GitPrDetail = MethodResult<"git.pr.detail">;
/** The stack a pull request belongs to (two or more members, root first); the detail carries null when it is alone or the provider has no stacks. */
export type GitPrStack = NonNullable<GitPrDetail["stack"]>;
export type GitPrStackMember = GitPrStack["members"][number];
export type GitPrCheck = GitPrDetail["checks"][number];
export type GitPrThread = GitPrDetail["threads"][number];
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

export function gitPrDetailQuery(client: AgentClient, target: GitTarget, repo: string, prNumber: number, options: GitPrQueryOptions = {}) {
  return {
    queryKey: keys.git.pr.detailOf(target, repo, prNumber),
    queryFn: (): Promise<GitPrDetail> => client.git.pr.detail({ target, repo, prNumber }),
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

export function useGitPrDetail(target: GitTarget | null, repo: string | null, prNumber: number | null, options: GitPrQueryOptions = {}): UseQueryResult<GitPrDetail> {
  const client = useClient();
  return useQuery(gitPrDetailQuery(client, target ?? { sessionId: "" }, repo ?? "", prNumber ?? 0, { ...options, enabled: target !== null && repo !== null && prNumber !== null && (options.enabled ?? true) }));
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

/** One stable random id per app instance (a page load): the host counts the watchers of a pull request by it. */
export const PR_WATCH_CLIENT_ID = `app-${typeof crypto === "undefined" ? Math.random().toString(36).slice(2) : crypto.randomUUID()}`;
/** A window hidden this long releases its watches; it watches again when it is visible. */
export const PR_WATCH_HIDDEN_MS = 6 * 60_000;

/**
 * Holds the host watch of one pull request while the PR tab shows it. The host publishes `forge.pr_changed`; the bus
 * invalidation refetches the tab. There is no interval and no polling:
 * - `watch` runs on mount, when the pull request number appears and each time the window becomes visible again (the host answers
 *   it with one read when its data is older than the cadence, so it also replaces the refetch on window focus);
 * - `unwatch` runs on unmount, when the number or repo changes, and after the window stayed hidden for 6 minutes
 *   (one `setTimeout` started on `visibilitychange` to hidden and cleared on visible).
 * A failed watch call is ignored: the tab still reads on demand.
 */
export function usePrWatch(target: GitTarget | null, repo: string | null, prNumber: number | null): void {
  const client = useClient();
  const sessionId = target !== null && "sessionId" in target ? target.sessionId : null;
  const projectId = target !== null && "projectId" in target ? target.projectId : null;
  useEffect(() => {
    if (target === null || repo === null || prNumber === null) return;
    const input = { target, repo, prNumber, clientId: PR_WATCH_CLIENT_ID };
    const hidden = (): boolean => typeof document !== "undefined" && document.visibilityState === "hidden";
    let held = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watch = (): void => { held = true; void client.git.pr.watch(input).catch(() => undefined); };
    const unwatch = (): void => { if (!held) return; held = false; void client.git.pr.unwatch(input).catch(() => undefined); };
    const onVisibility = (): void => {
      clearTimeout(timer);
      timer = undefined;
      if (hidden()) timer = setTimeout(unwatch, PR_WATCH_HIDDEN_MS);
      else watch();
    };
    if (!hidden()) watch();
    else onVisibility();
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(timer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      unwatch();
    };
    // `target` is keyed by its id fields: a new object of the same target must not re-watch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, sessionId, projectId, repo, prNumber]);
}
