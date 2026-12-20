import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { RECENT_SESSIONS } from "./Recent";

export const recentSessionsQuery = (client: ReturnType<typeof useClient>, projectId: string | null) => ({
  queryKey: keys.sessions.recent(projectId ?? ""),
  queryFn: async () => (await client.sessions.list({ ...(projectId === null ? { noProject: true } : { projectId }), topLevel: true, limit: RECENT_SESSIONS })).items,
});

export function useRecentSessions(projectId: string | null) {
  const client = useClient();
  return useQuery(recentSessionsQuery(client, projectId));
}
