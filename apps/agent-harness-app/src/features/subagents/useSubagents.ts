import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useRootScope } from "../sessions/RootSession";


export type SubagentScope = { readonly sessionId: string } | { readonly projectId: string };

export function useSubagents(scope: SubagentScope | null) {
  const client = useClient();
  const query = useQuery({
    queryKey: keys.subagents.of(scope ?? {}),
    queryFn: async () => (await client.sessions.subagents(scope as SubagentScope)).items,
    enabled: scope !== null,
    retry: false,
  });
  return query;
}

export function useSubagentsOfRoot(sessionId: string | null) {
  const root = useRootScope(sessionId);
  const query = useSubagents(root.rootId === null ? null : { sessionId: root.rootId });
  return { query, rootId: root.rootId, pending: sessionId !== null && !root.ready };
}
