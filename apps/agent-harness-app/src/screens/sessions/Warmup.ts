import type { QueryClient } from "@tanstack/react-query";
import type { AgentClient } from "@agent-harness/client-sdk";

import { STALE_MS, keys } from "../../client/Query";
import { recentSessionsQuery } from "./useRecentSessions";


let chunks: Promise<unknown> | null = null;

export function preloadNewSessionChunks(): Promise<unknown> {
  chunks ??= Promise.all([import("./NewSessionScreen"), import("../../features/chat/ComposerCodeMirror")]).catch(() => { chunks = null; });
  return chunks;
}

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

export const NEW_SESSION_CONTROL = 'a[href$="/new"], a[href$="/sessions?new=1"]';
