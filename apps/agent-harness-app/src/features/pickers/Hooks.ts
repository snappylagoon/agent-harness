import { useQuery } from "@tanstack/react-query";

import { listAllSessions } from "../sessions/ListAll";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

// The lists the pickers and the screens share, each under the key of client/Query.ts it already had, so a list opened in one place costs nothing in the next.

/** The sessions of the caller, all of them (`sessions.list` has no text search: the picker filters what it has). */
export function useSessionList() {
  const client = useClient();
  return useQuery({ queryKey: keys.sessions.list(), queryFn: () => listAllSessions(client, {}) });
}

/** The agents of the catalogue (`agents.list`). */
export function useAgentList() {
  const client = useClient();
  return useQuery({ queryKey: keys.agentCatalogue, queryFn: async () => (await client.agents.list({})).items, retry: false });
}

/** The prompts of the operations (`prompts.list`). A token without the ConfigAdmin scope is refused: the picker hides itself. */
export function usePromptList() {
  const client = useClient();
  return useQuery({ queryKey: keys.prompts.list, queryFn: async () => (await client.prompts.list({})).items, retry: false });
}

/** The MCP servers (`mcp.servers.list`). */
export function useMcpServerList() {
  const client = useClient();
  return useQuery({ queryKey: keys.mcp.servers, queryFn: async () => (await client.mcp.servers.list({})).items, retry: false });
}

/** The browser access profiles (`browser_profiles.list`), under the key and function of the Settings tab so the cache is shared. */
export function useBrowserProfileList() {
  const client = useClient();
  return useQuery({ queryKey: keys.commands.browserProfiles, queryFn: async () => (await client.browserProfiles.list({})).items, retry: false });
}

/** The session types (`session_types.list`). */
export function useSessionTypeList() {
  const client = useClient();
  return useQuery({ queryKey: keys.config.types, queryFn: async () => (await client.sessionTypes.list({})).items });
}
