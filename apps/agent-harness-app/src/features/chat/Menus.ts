import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

// What the composer's pickers and the "+" menu list. Each list is a query that loads when it is wanted (`enabled`: a picker or a menu is open, or
// a command line is being run) and is cached under a key of client/Query.ts, so the second opening costs nothing.

/** The commands, with what is on in the session and what the caller may run (no session: the landing's, all that exist). */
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
  return useQuery({ queryKey: keys.commands.skills, queryFn: async () => (await client.skills.list({})).items, enabled });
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
