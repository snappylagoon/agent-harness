import type { QueryClient } from "@tanstack/react-query";
import type { AgentClient } from "@agent-harness/client-sdk";

import { STALE_MS, keys } from "../../client/Query";
import { recentSessionsQuery } from "./useRecentSessions";

// Everything the new-session landing needs, loaded before the click: its code (the screen and the editor of the composer) and the queries it opens
// with. Called once at app start (idle) and on hover or focus of a "New session" control (`NewSessionWarmup.tsx`). A repeat is cheap: the chunk
// import is one promise, and `prefetchQuery` does nothing for data that is still fresh. These queries are the ones the landing's hooks run (same
// key, same function, same `staleTime`), so the landing finds them in the cache.

let chunks: Promise<unknown> | null = null;

/** Load the landing's code: the screen chunk, then the editor chunk the composer would otherwise load only after the screen mounted. */
export function preloadNewSessionChunks(): Promise<unknown> {
  chunks ??= Promise.all([import("./NewSessionScreen"), import("../../features/chat/ComposerCodeMirror")]).catch(() => { chunks = null; });
  return chunks;
}

/** Start the queries of the landing for the scope (`projectId`, null: chats with no project). No result is awaited, a failure is ignored (the landing asks again). */
export function prefetchNewSession(client: AgentClient, queries: QueryClient, projectId: string | null): void {
  const warm = (queryKey: readonly unknown[], queryFn: () => Promise<unknown>, staleTime: number): void => void queries.prefetchQuery({ queryKey, queryFn, staleTime, retry: false }).catch(() => undefined);
  warm(keys.models, async () => (await client.models.list({})).items, STALE_MS.models);
  warm(keys.commands.skills, async () => (await client.skills.list({})).items, STALE_MS.slow);
  const recent = recentSessionsQuery(client, projectId);
  warm(recent.queryKey, recent.queryFn, STALE_MS.default);
  if (projectId === null) {
    warm(keys.workspaceFolders, async () => (await client.workspace.folders.list({})).items, STALE_MS.slow);
    return;
  }
  warm(keys.projects.get(projectId), () => client.projects.get({ projectId }), STALE_MS.default);
  warm(keys.projects.repos(projectId), async () => (await client.projects.repos.list({ projectId })).items, STALE_MS.slow);
  warm(keys.projects.workspaces(projectId), () => client.projects.workspaces.list({ projectId }), STALE_MS.default);
}

export function warmNewSession(client: AgentClient, queries: QueryClient, projectId: string | null): void {
  void preloadNewSessionChunks();
  prefetchNewSession(client, queries, projectId);
}

/** A control that opens the landing: a link to `.../new` (the rail, the chat header, the tab strip's plus). */
export const NEW_SESSION_CONTROL = 'a[href$="/new"], a[href$="/sessions?new=1"]';
