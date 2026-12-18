import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isAgentError } from "@agent-harness/client-sdk";
import { useRef, useState } from "react";

import { INITIAL_GIT_BRANCH_STATE, GitBranchEventKind, GitBranchPhase, gitBranchFailureText, pickableIn, reduceGitBranch } from "./GitBranchChipState";
import type { GitBranchEvent, GitBranchState } from "./GitBranchChipState";
import { gitBranchesApi } from "../../client/GitBranches";
import type { GitBranchList } from "../../client/GitBranches";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifyError } from "../../lib/Toast";

// The list of git branches of a session and the one switch in flight, behind the one reducer of `GitBranchChipState.ts`. The hook owns the dispatch: a pick starts the host call
// only when the reducer takes it, and the answer of an older call is dropped by its request id.

export type GitBranches = {
  readonly list: GitBranchList | undefined;
  readonly state: GitBranchState;
  dispatch(event: GitBranchEvent): void;
  pick(repo: string, branch: string): void;
};

export function useGitBranches(sessionId: string | null, running: boolean): GitBranches {
  const client = useClient();
  const queries = useQueryClient();
  const query = useQuery({ queryKey: keys.sessions.gitBranches(sessionId ?? ""), queryFn: () => gitBranchesApi(client).list({ sessionId: sessionId! }), enabled: sessionId !== null, retry: false });
  const [state, setState] = useState<GitBranchState>(INITIAL_GIT_BRANCH_STATE);
  const current = useRef({ state, running, list: query.data });
  current.current.running = running;
  current.current.list = query.data;
  const requests = useRef(0);

  const refresh = (): Promise<unknown> => Promise.all([queries.invalidateQueries({ queryKey: keys.sessions.all }), queries.invalidateQueries({ queryKey: keys.projects.all })]);
  const apply = (event: GitBranchEvent): GitBranchState => {
    const { running: busy, list } = current.current;
    const next = reduceGitBranch(current.current.state, event, { running: busy, pickable: pickableIn(list) });
    current.current.state = next;
    setState(next);
    return next;
  };
  const dispatch = (event: GitBranchEvent): void => {
    apply(event);
    // a popover that opens reads the branches again: a branch may have been made or taken since
    if (event.kind === GitBranchEventKind.Opened) void queries.invalidateQueries({ queryKey: keys.sessions.gitBranches(sessionId ?? "") });
  };
  const pick = (repo: string, branch: string): void => {
    const requestId = requests.current + 1;
    if (sessionId === null || apply({ kind: GitBranchEventKind.Picked, repo, branch, requestId }).phase !== GitBranchPhase.Switching) return;
    requests.current = requestId;
    gitBranchesApi(client)
      .switch({ sessionId, repo, branch })
      .then(
        () => {
          apply({ kind: GitBranchEventKind.Switched, requestId });
          return refresh();
        },
        (error: unknown) => {
          const message = gitBranchFailureText(isAgentError(error) ? error.code : null, messageOf(error));
          apply({ kind: GitBranchEventKind.SwitchFailed, requestId, message });
          void notifyError(new Error(message));
          return queries.invalidateQueries({ queryKey: keys.sessions.gitBranches(sessionId) });
        },
      );
  };
  return { list: query.data, state, dispatch, pick };
}
