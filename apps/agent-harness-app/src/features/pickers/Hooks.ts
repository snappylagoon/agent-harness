import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";

import { drawingFirstPage } from "../sessions/ListAll";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";


export function useSessionList(enabled = true) {
  const client = useClient();
  const queries = useQueryClient();
  const queryKey = keys.sessions.list();
  return useQuery({ queryKey, queryFn: drawingFirstPage(queries, queryKey, client, {}), enabled });
}

export function useAgentList() {
  const client = useClient();
  return useQuery({ queryKey: keys.agentCatalogue, queryFn: async () => (await client.agents.list({})).items, retry: false });
}

export function useAgentDetail(agentId: string | null) {
  const client = useClient();
  return useQuery({
    queryKey: keys.agentDetail(agentId),
    queryFn: agentId === null ? skipToken : async ({ signal }) => (await client.agents.get({ agentId }, { signal })).agent,
    retry: false,
  });
}

export function usePromptList() {
  const client = useClient();
  return useQuery({ queryKey: keys.prompts.list, queryFn: async () => (await client.prompts.list({})).items, retry: false });
}

export function useUserPromptCatalogue() {
  const client = useClient();
  return useQuery({ queryKey: keys.userPrompts.list(null), queryFn: async () => (await client.userPrompts.list({})).items, retry: false });
}

export function useMcpServerList() {
  const client = useClient();
  return useQuery({ queryKey: keys.mcp.servers, queryFn: async () => (await client.mcp.servers.list({})).items, retry: false });
}

export function useBrowserProfileList() {
  const client = useClient();
  return useQuery({ queryKey: keys.commands.browserProfiles, queryFn: async () => (await client.browserProfiles.list({})).items, retry: false });
}

export function useSessionTypeList() {
  const client = useClient();
  return useQuery({ queryKey: keys.config.types, queryFn: async () => (await client.sessionTypes.list({})).items });
}
