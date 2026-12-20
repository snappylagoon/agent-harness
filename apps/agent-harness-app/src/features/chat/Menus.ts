import { useQuery } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";

import type { AgentClient } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { STALE_MS, keys } from "../../client/Query";


export function useCommandList(sessionId: string | null, enabled: boolean) {
  const client = useClient();
  return useQuery({
    queryKey: keys.commands.list(sessionId),
    queryFn: async () => (await client.commands.list(sessionId === null ? {} : { sessionId })).items,
    enabled,
  });
}

export function useSkillList(enabled: boolean) {
  const client = useClient();
  return useQuery({ queryKey: keys.commands.skills, queryFn: async () => (await client.skills.list({})).items, enabled, staleTime: STALE_MS.slow });
}

export function useToolList(sessionId: string | null, enabled: boolean) {
  const client = useClient();
  return useQuery({
    queryKey: keys.commands.tools(sessionId),
    queryFn: async () => (await client.tools.list(sessionId === null ? {} : { sessionId })).items,
    enabled,
  });
}

export function usePluginList(enabled: boolean) {
  const client = useClient();
  return useQuery({ queryKey: keys.commands.plugins, queryFn: async () => (await client.plugins.list({})).items, enabled });
}

export function findFiles(queries: QueryClient, client: AgentClient, sessionId: string, kind: "file" | "folder" | null, query: string) {
  return queries.fetchQuery({
    queryKey: keys.files.find(sessionId, kind, query),
    queryFn: () => client.files.find({ sessionId, query, ...(kind === null ? {} : { kind }) }),
    staleTime: 0,
    retry: false,
  });
}
