import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useRootScope } from "../sessions/RootSession";

// The ONE read of "the delegates of this root session" (`sessions.delegates`, the whole tree under the chat, nested delegates included). The sidebar
// nesting, the chat transcript and the tab picker all use it, so they show the same agents. The list is not polled: the bus events of a turn, a job and a delegate
// invalidate `keys.agents` (`useBusInvalidation`).

export type DelegateScope = { readonly sessionId: string } | { readonly projectId: string };

/** The delegates of a root chat (or of a project), or nothing while `scope` is null. */
export function useDelegates(scope: DelegateScope | null) {
  const client = useClient();
  const query = useQuery({
    queryKey: keys.agents.of(scope ?? {}),
    queryFn: async () => (await client.sessions.delegates(scope as DelegateScope)).items,
    enabled: scope !== null,
    retry: false,
  });
  return query;
}

/**
 * The delegates of the chat tree `sessionId` belongs to: from a sub-agent's session the walk goes up to the root first (`useRootScope`, the app's one
 * root resolution), so a delegate, a nested one or the root itself list the same agents. `pending` is true while the root is not known yet.
 */
export function useDelegatesOfRoot(sessionId: string | null) {
  const root = useRootScope(sessionId);
  const query = useDelegates(root.rootId === null ? null : { sessionId: root.rootId });
  return { query, rootId: root.rootId, pending: sessionId !== null && !root.ready };
}
