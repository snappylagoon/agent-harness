import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { listAllSessions } from "../sessions/ListAll";


export async function chatsOf(client: ReturnType<typeof useClient>, projectId: string | null) {
  return listAllSessions(client, projectId === null ? { noProject: true, topLevel: true } : { projectId, topLevel: true });
}

export function useScopedSessions(projectId: string | null) {
  const client = useClient();
  return useQuery({ queryKey: keys.sessions.list({ project: projectId ?? "" }), queryFn: () => chatsOf(client, projectId) });
}
