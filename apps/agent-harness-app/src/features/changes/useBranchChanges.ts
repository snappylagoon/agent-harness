import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useReducer, useRef } from "react";

import type { MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { BranchEventKind, INITIAL_BRANCH_VIEW, branchViewReducer } from "./BranchView";
import type { BranchViewModel } from "./BranchView";

// What the branch of each repo of the session's task folder changed since its base (`sessions.branch_changes.list`), read through one query under
// `keys.sessions`, so the refresh of a turn that ended reads it again. It holds no feed of its own: the pane's `useTurnChanges` (watch) refreshes this key too.
// The reducer (`branchViewReducer`) owns the state; each read has a request id, so a late answer of an older read is ignored.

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
    queryFn: async () => {
      sequence.current += 1;
      const requestId = sequence.current;
      dispatch({ kind: BranchEventKind.Refreshed, requestId });
      try {
        const answer = await client.sessions.branchChanges.list({ sessionId: id });
        dispatch({ kind: BranchEventKind.Loaded, requestId, answer });
        return answer;
      } catch (error) {
        dispatch({ kind: BranchEventKind.Failed, requestId, error });
        throw error;
      }
    },
    enabled: options.enabled !== false && sessionId !== null && sessionId !== "",
    retry: false,
  });
  // an answer the cache already holds (the pane was left and opened again) is the first answer, for request 0
  const cached = useRef(query.data);
  useEffect(() => {
    if (cached.current !== undefined) {
      dispatch({ kind: BranchEventKind.Loaded, requestId: 0, answer: cached.current });
    }
  }, []);
  const refetch = query.refetch;
  const retry = useCallback(() => {
    sequence.current += 1;
    dispatch({ kind: BranchEventKind.Requested, requestId: sequence.current });
    void refetch();
  }, [refetch]);
  const diff = useCallback((path: string, repo?: string) => client.sessions.branchChanges.diff({ sessionId: id, path, ...(repo === undefined ? {} : { repo }) }), [client, id]);
  return { view, retry, diff };
}
