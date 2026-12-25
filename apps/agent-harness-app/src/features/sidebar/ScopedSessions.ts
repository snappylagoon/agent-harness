import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { drawingFirstPage, listAllSessions } from "../sessions/ListAll";


const chatParams = (projectId: string | null) => (projectId === null ? { noProject: true, topLevel: true } : { projectId, topLevel: true });

export async function chatsOf(client: ReturnType<typeof useClient>, projectId: string | null) {
  return listAllSessions(client, chatParams(projectId));
}

export function useScopedSessions(projectId: string | null) {
  const client = useClient();
  const queries = useQueryClient();
  const queryKey = keys.sessions.list({ project: projectId ?? "" });
  return useQuery({ queryKey, queryFn: drawingFirstPage(queries, queryKey, client, chatParams(projectId)) });
}
