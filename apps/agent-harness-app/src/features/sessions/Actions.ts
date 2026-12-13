import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError, notifySuccess } from "../../lib/Toast";
import { ARCHIVED_STATE, LIVE_STATE } from "./Edit";

// What a person does to one session from a menu, as mutations over the client. Each refreshes the `sessions` queries (the sidebar, the
// chat header and "All sessions" share them). Rename and Settings are in their dialogs, which show a refusal in place.

export function useSessionActions() {
  const client = useClient();
  const queries = useQueryClient();
  const refresh = (): Promise<void> => queries.invalidateQueries({ queryKey: keys.sessions.all });

  const setState = (state: typeof ARCHIVED_STATE | typeof LIVE_STATE, done: string) => ({
    mutationFn: (sessionId: string) => client.sessions.update({ sessionId, state }),
    onSuccess: async () => {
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
