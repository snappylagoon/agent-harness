import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { listAllSessions } from "../sessions/ListAll";

// The chats the sidebar lists, shared with the chat header's session selector so the two cannot drift.

/** Every top-level chat of the scope, following the cursor of `sessions.list`. */
function topLevelOf(client: ReturnType<typeof useClient>, projectId: string | null) {
  return listAllSessions(client, { ...(projectId === null ? {} : { projectId }), topLevel: true });
}

/**
 * The chats of one project, or with `projectId` null the chats that have no project. The wire cannot say "no project" (`project_id` only
 * filters in) and a session carries no project field, so for none the top-level chats are listed and the ones of every project are dropped here.
 */
export async function chatsOf(client: ReturnType<typeof useClient>, projectId: string | null) {
  const top = await topLevelOf(client, projectId);
  if (projectId !== null) {
    return top;
  }
  // One request per project: dropping it needs a "no project" filter on the wire (host, storage, protocol, SDK), not built yet.
  const projects = (await client.projects.list({})).items;
  const bound = new Set((await Promise.all(projects.map(async (project) => (await topLevelOf(client, project.id)).map((row) => row.id)))).flat());
  return top.filter((row) => !bound.has(row.id));
}

/** The chats of the project (null: the chats with no project), under one query key for every list that shows them. */
export function useScopedSessions(projectId: string | null) {
  const client = useClient();
  return useQuery({ queryKey: keys.sessions.list({ project: projectId ?? "" }), queryFn: () => chatsOf(client, projectId) });
}
