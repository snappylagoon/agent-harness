import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isAgentError } from "@agent-harness/client-sdk";
import { useEffect, useRef, useState } from "react";

import { INITIAL_GIT_BRANCH_STATE, GitBranchEventKind, GitBranchPhase, gitBranchFailureText, pickableIn, reduceGitBranch } from "./GitBranchChipState";
import type { GitBranchEvent, GitBranchState } from "./GitBranchChipState";
import { gitBranchesApi, projectGitBranchesApi } from "../../client/GitBranches";
import type { GitBranchList } from "../../client/GitBranches";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifyError } from "../../lib/Toast";

// The list of git branches of a session or a project (optionally one of its task folders) and the one switch in flight, behind the one reducer of `GitBranchChipState.ts`.
// The hook owns the dispatch: a pick starts the host call only when the reducer takes it, and the answer of an older call is dropped by its request id.

export const GitBranchTargetKind = { Session: "session", Project: "project" } as const;
export type GitBranchTarget =
  | { readonly kind: typeof GitBranchTargetKind.Session; readonly sessionId: string }
  | { readonly kind: typeof GitBranchTargetKind.Project; readonly projectId: string; readonly workspace: string | null };

export type GitBranches = {
  readonly list: GitBranchList | undefined;
  readonly state: GitBranchState;
  dispatch(event: GitBranchEvent): void;
  pick(repo: string, branch: string): void;
};

const queryKeyOf = (target: GitBranchTarget | null) => {
  if (target === null) return ["git_branches", "none"] as const;
  return target.kind === GitBranchTargetKind.Session ? keys.sessions.gitBranches(target.sessionId) : keys.projects.gitBranches(target.projectId, target.workspace);
};

const targetKeyOf = (target: GitBranchTarget | null): string => {
  if (target === null) return "";
  return target.kind === GitBranchTargetKind.Session ? `s:${target.sessionId}` : `p:${target.projectId}:${target.workspace ?? ""}`;
};

export function useGitBranches(target: GitBranchTarget | null, running: boolean): GitBranches {
  const client = useClient();
  const queries = useQueryClient();
  const queryKey = queryKeyOf(target);
  const query = useQuery({
    queryKey,
    queryFn: () =>
      target!.kind === GitBranchTargetKind.Session
        ? gitBranchesApi(client).list({ sessionId: target!.sessionId })
        : projectGitBranchesApi(client).list({ projectId: target!.projectId, ...(target!.workspace === null ? {} : { workspace: target!.workspace }) }),
    enabled: target !== null,
    retry: false,
  });
  const [state, setState] = useState<GitBranchState>(INITIAL_GIT_BRANCH_STATE);
  const current = useRef({ state, running, list: query.data });
  current.current.running = running;
  current.current.list = query.data;
  const requests = useRef(0);
  const targetKey = targetKeyOf(target);

  useEffect(() => {
    requests.current += 1;
    current.current.state = INITIAL_GIT_BRANCH_STATE;
    setState(INITIAL_GIT_BRANCH_STATE);
  }, [targetKey]);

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
    if (event.kind === GitBranchEventKind.Opened && target !== null) void queries.invalidateQueries({ queryKey });
  };
  const pick = (repo: string, branch: string): void => {
    const requestId = requests.current + 1;
    if (target === null || apply({ kind: GitBranchEventKind.Picked, repo, branch, requestId }).phase !== GitBranchPhase.Switching) return;
    requests.current = requestId;
    const call =
      target.kind === GitBranchTargetKind.Session
        ? gitBranchesApi(client).switch({ sessionId: target.sessionId, repo, branch })
        : projectGitBranchesApi(client).switch({ projectId: target.projectId, ...(target.workspace === null ? {} : { workspace: target.workspace }), repo, branch });
    call.then(
      () => {
        apply({ kind: GitBranchEventKind.Switched, requestId });
        return refresh();
      },
      (error: unknown) => {
        const message = gitBranchFailureText(isAgentError(error) ? error.code : null, messageOf(error));
        apply({ kind: GitBranchEventKind.SwitchFailed, requestId, message });
        void notifyError(new Error(message));
        return queries.invalidateQueries({ queryKey });
      },
    );
  };
  return { list: query.data, state, dispatch, pick };
}
