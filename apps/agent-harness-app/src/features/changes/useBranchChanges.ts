import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useReducer, useRef } from "react";

import type { MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { BranchEventKind, INITIAL_BRANCH_VIEW, branchViewReducer } from "./BranchView";
import type { BranchViewModel } from "./BranchView";

// What the branch of each repo of the session's task folder changed since its base (`sessions.branch_changes.list`), read through one query under
// `keys.sessions`, so the refresh of a turn that ended reads it again. It holds no feed of its own: the host's `turn_changes.recorded` event refreshes this key (`CHANGES_RECORDED`).
// The reducer (`branchViewReducer`) owns the state; each read has a request id (set from the query state in effects), so a late answer of an older read is ignored.

export type BranchDiffAnswer = MethodResult<"sessions.branch_changes.diff">;

export type BranchChangesView = {
  readonly view: BranchViewModel;
  /** Read again after a failure: the view goes to Loading first. */
  readonly retry: () => void;
  readonly diff: (path: string, repo?: string) => Promise<BranchDiffAnswer>;
};

export function useBranchChanges(sessionId: string | null, options: { readonly enabled?: boolean } = {}): BranchChangesView {
  const client = useClient();
  const id = sessionId ?? "";
  const [view, dispatch] = useReducer(branchViewReducer, INITIAL_BRANCH_VIEW);
  const sequence = useRef(0);
  const query = useQuery({
    queryKey: keys.sessions.branchChanges(id),
    queryFn: () => client.sessions.branchChanges.list({ sessionId: id }),
    enabled: options.enabled !== false && sessionId !== null && sessionId !== "",
    retry: false,
  });
  // The query state feeds the reducer (no dispatch inside the query function): a read that starts is a new request id, the answer of that read is
  // loaded under it, a failure fails it. A cached answer shown at once is loaded under the current id.
  const fetching = query.fetchStatus === "fetching";
  useEffect(() => {
    if (fetching) {
      sequence.current += 1;
      dispatch({ kind: BranchEventKind.Refreshed, requestId: sequence.current });
    }
  }, [fetching]);
  const { data, dataUpdatedAt, error, errorUpdatedAt } = query;
  useEffect(() => {
    if (data !== undefined) {
      dispatch({ kind: BranchEventKind.Loaded, requestId: sequence.current, answer: data });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataUpdatedAt]);
  useEffect(() => {
    if (error !== null && errorUpdatedAt > 0) {
      dispatch({ kind: BranchEventKind.Failed, requestId: sequence.current, error });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [errorUpdatedAt]);
  const refetch = query.refetch;
  const retry = useCallback(() => {
    sequence.current += 1;
    dispatch({ kind: BranchEventKind.Requested, requestId: sequence.current });
    void refetch();
  }, [refetch]);
  const diff = useCallback((path: string, repo?: string) => client.sessions.branchChanges.diff({ sessionId: id, path, ...(repo === undefined ? {} : { repo }) }), [client, id]);
  return { view, retry, diff };
}
