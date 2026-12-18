import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { RECENT_SESSIONS } from "./Recent";

/** The query of "Last used": ONE small page (`RECENT_SESSIONS` rows, newest activity first) of the scope, never every page of it. Shared with the warm-up (`Warmup.ts`). */
export const recentSessionsQuery = (client: ReturnType<typeof useClient>, projectId: string | null) => ({
  queryKey: keys.sessions.recent(projectId ?? ""),
  queryFn: async () => (await client.sessions.list({ ...(projectId === null ? { noProject: true } : { projectId }), topLevel: true, limit: RECENT_SESSIONS })).items,
});

export function useRecentSessions(projectId: string | null) {
  const client = useClient();
  return useQuery(recentSessionsQuery(client, projectId));
}
