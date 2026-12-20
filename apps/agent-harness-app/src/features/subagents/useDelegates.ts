import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useRootScope } from "../sessions/RootSession";


export type DelegateScope = { readonly sessionId: string } | { readonly projectId: string };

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

export function useDelegatesOfRoot(sessionId: string | null) {
  const root = useRootScope(sessionId);
  const query = useDelegates(root.rootId === null ? null : { sessionId: root.rootId });
  return { query, rootId: root.rootId, pending: sessionId !== null && !root.ready };
}
