import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { listAllSessions } from "../sessions/ListAll";

// The chats the sidebar lists, shared with the chat header's session selector so the two cannot drift.

/** The top-level chats of one project, or with `projectId` null the chats that have no project (`no_project`): one request either way. */
export async function chatsOf(client: ReturnType<typeof useClient>, projectId: string | null) {
  return listAllSessions(client, projectId === null ? { noProject: true, topLevel: true } : { projectId, topLevel: true });
}

/** The chats of the project (null: the chats with no project), under one query key for every list that shows them. */
export function useScopedSessions(projectId: string | null) {
  const client = useClient();
  return useQuery({ queryKey: keys.sessions.list({ project: projectId ?? "" }), queryFn: () => chatsOf(client, projectId) });
}
