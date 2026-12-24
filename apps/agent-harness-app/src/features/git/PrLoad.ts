import type { UseQueryResult } from "@tanstack/react-query";
import { useEffect, useReducer, useRef, useSyncExternalStore } from "react";

import { ProviderId } from "@agent-harness/core/Projects";

import type { GitPrCurrent, GitPrDetail } from "../../client/PullRequests";
import { forgeRevisionKey, getRevision, revisionsVersion, subscribeRevisions } from "../events/ForgeRevisions";
import { INITIAL_LOAD_STATE, LoadEventKind, LoadPhase, reduceLoad } from "./PrLoadState";
import type { LoadEvent, LoadState } from "./PrLoadState";

/** What the PR tab holds while it is Ready: the answer for the branch and, once read, the detail of its pull request. */
export type PrLoadValue = { readonly data: Exclude<GitPrCurrent, { status: "unavailable" }>; readonly detail: GitPrDetail | undefined };
export type PrLoad = LoadState<PrLoadValue>;

/** The PR wire carries no provider yet, and GitHub is the only one: the key of the revision store uses it. */
const PR_PROVIDER = ProviderId.Github;

/**
 * Drives `reduceLoad` from the react-query results of the PR tab (the queries stay the transport; the state is the value the tab renders).
 * - mount or repo change: Open; unmount or repo change: Close
 * - a new answer: Refresh (a no-op unless Ready), then Loaded with the held revision, or Unavailable. After Error or Unavailable the
 *   answer restarts the lifecycle (Close, Open) so Try again and Refresh work
 * - a failed read: Refresh, then Failed (keeps the value, adds the stale line)
 * - a newer revision in the store (a `forge.pr_changed` event): Invalidated
 */
export function usePrLoad(repoPath: string | null, number: number | null, current: UseQueryResult<GitPrCurrent>, detail: UseQueryResult<GitPrDetail>): PrLoad {
  const [load, dispatch] = useReducer((state: PrLoad, event: LoadEvent<PrLoadValue>) => reduceLoad(state, event), INITIAL_LOAD_STATE as PrLoad);
  useSyncExternalStore(subscribeRevisions, revisionsVersion);
  const revision = repoPath !== null && number !== null ? getRevision(forgeRevisionKey(PR_PROVIDER, repoPath, number)) : 0;
  const phase = useRef<LoadPhase>(load.phase);
  phase.current = load.phase;
  const revisionRef = useRef(revision);
  revisionRef.current = revision;

  useEffect(() => {
    if (repoPath === null) return;
    dispatch({ kind: LoadEventKind.Open });
    return () => dispatch({ kind: LoadEventKind.Close });
  }, [repoPath]);

  useEffect(() => {
    if (repoPath === null || current.data === undefined) return;
    if (phase.current === LoadPhase.Error || phase.current === LoadPhase.Unavailable) {
      dispatch({ kind: LoadEventKind.Close });
      dispatch({ kind: LoadEventKind.Open });
    }
    dispatch({ kind: LoadEventKind.Refresh });
    const data = current.data;
    if (data.status === "unavailable") dispatch({ kind: LoadEventKind.Unavailable, reason: data.reason });
    else dispatch({ kind: LoadEventKind.Loaded, value: { data, detail: detail.data }, revision: revisionRef.current });
    // The answers are keyed by their update time: a new object of equal content is still a new answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoPath, current.dataUpdatedAt, detail.dataUpdatedAt]);

  useEffect(() => {
    if (repoPath === null || !current.isError) return;
    dispatch({ kind: LoadEventKind.Refresh });
    dispatch({ kind: LoadEventKind.Failed, message: current.error.message, at: current.errorUpdatedAt });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoPath, current.errorUpdatedAt]);

  useEffect(() => {
    if (revision > 0) dispatch({ kind: LoadEventKind.Invalidated, revision });
  }, [revision]);

  return load;
}
