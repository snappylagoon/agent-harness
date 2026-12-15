import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";


// The ONE root-resolution helper of the app: the root chat of a session (a sub-agent's session has a `parent_session_id`, a root has none) and
// the project that root is bound to. The navigation owner and sidebar ancestry queries both use it,
// so "which chat does this session belong to" has one answer. Never walk `parentSessionId` anywhere else.

/** How far up the walk goes: a deeper chain (or a cycle the host should not have) stops here. */
export const ROOT_DEPTH_CAP = 8;

/** Only what the walk reads, so a test passes a small fake. */
export type RootClient = {
  readonly sessions: {
    get(params: { sessionId: string }): Promise<{ session: { parentSessionId?: string | null } }>;
    project: { get(params: { sessionId: string }): Promise<{ project: { id: string } | null }> };
  };
};

/** Walk `parentSessionId` up from the session: the root's id and the chain from the session to the root. A parent that cannot be read ends the walk at the last session found; a cycle ends it too. */
export async function rootOf(client: RootClient, sessionId: string): Promise<{ rootId: string; chain: string[] }> {
  const chain = [sessionId];
  let parentId = (await client.sessions.get({ sessionId })).session.parentSessionId ?? null;
  while (parentId !== null && !chain.includes(parentId) && chain.length < ROOT_DEPTH_CAP) {
    let next: string | null;
    try {
      next = (await client.sessions.get({ sessionId: parentId })).session.parentSessionId ?? null;
    } catch {
      break;
    }
    chain.push(parentId);
    parentId = next;
  }
  return { rootId: chain[chain.length - 1]!, chain };
}

/** The project the root chat is bound to, or null for a chat with none. */
export async function projectOfRoot(client: RootClient, rootId: string): Promise<string | null> {
  return (await client.sessions.project.get({ sessionId: rootId })).project?.id ?? null;
}

/** What `keys.sessions.root` holds: the one query of it, read by the hook below and by the navigation owner, so the key has one shape. */
export function rootScopeQuery(client: RootClient, sessionId: string) {
  return {
    queryKey: keys.sessions.root(sessionId),
    queryFn: async () => {
      const { rootId } = await rootOf(client, sessionId);
      return { rootId, projectId: await projectOfRoot(client, rootId) };
    },
  };
}

export type RootPhase = "pending" | "ready" | "failed";

/** The root and project of the open session; `ready` is false until both are known (and when the session cannot be read); `reading` says whether the read is still going, worked or failed. */
export function useRootScope(sessionId: string | null): { rootId: string | null; projectId: string | null; ready: boolean; reading: RootPhase } {
  const client = useClient();
  const query = useQuery({
    ...rootScopeQuery(client, sessionId ?? ""),
    queryKey: keys.sessions.root(sessionId),
    enabled: sessionId !== null,
    retry: false,
  });
  const reading: RootPhase = query.data !== undefined ? "ready" : sessionId === null || query.isError ? "failed" : "pending";
  return query.data === undefined ? { rootId: null, projectId: null, ready: false, reading } : { ...query.data, ready: true, reading };
}
