import { useMutation, useQueryClient } from "@tanstack/react-query";

import { isAgentError } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifyError, notifySuccess } from "../../lib/Toast";
import { closeSessionPanes } from "../layout/LayoutStore";
import { ARCHIVED_STATE, LIVE_STATE } from "./Edit";


export function useSessionActions() {
  const client = useClient();
  const queries = useQueryClient();
  const refresh = (): Promise<void> => queries.invalidateQueries({ queryKey: keys.sessions.all });

  const setState = (state: typeof ARCHIVED_STATE | typeof LIVE_STATE, done: string) => ({
    mutationFn: (sessionId: string) => client.sessions.update({ sessionId, state }),
    onSuccess: async (_result: unknown, sessionId: string) => {
      if (state === ARCHIVED_STATE) closeSessionPanes(sessionId);
      await refresh();
      notifySuccess(done);
    },
    onError: notifyError,
  });
  const archive = useMutation(setState(ARCHIVED_STATE, "Session archived"));
  const restore = useMutation(setState(LIVE_STATE, "Session restored"));
  const remove = useMutation({
    mutationFn: (sessionId: string) => client.sessions.delete({ sessionId }),
    onSuccess: async () => {
      await refresh();
      notifySuccess("Session deleted");
    },
    onError: notifyError,
  });
  return { archive, restore, remove };
}

export type BulkStep = (sessionId: string) => Promise<void>;

export async function runBulk(ids: readonly string[], step: BulkStep, report: (id: string, error: string | null) => void, stopped: () => boolean = () => false): Promise<void> {
  for (const id of ids) {
    if (stopped()) {
      return;
    }
    try {
      await step(id);
      report(id, null);
    } catch (error) {
      report(id, isAgentError(error) && error.status === 404 ? null : messageOf(error));
    }
  }
}

export function useBulkSteps(): { readonly restore: BulkStep; readonly remove: BulkStep; readonly refresh: () => Promise<void> } {
  const client = useClient();
  const queries = useQueryClient();
  return {
    restore: async (sessionId) => void (await client.sessions.update({ sessionId, state: LIVE_STATE })),
    remove: async (sessionId) => void (await client.sessions.delete({ sessionId })),
    refresh: () => queries.invalidateQueries({ queryKey: keys.sessions.all }),
  };
}
