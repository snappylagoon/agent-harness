import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { ORCHESTRATOR_AGENT } from "./Tabs";

/** Whether the chat gets the Tasks and Orchestrator tabs: it is bound to the orchestrator agent, or it is an agent's own session (`agentSessions`: its Tasks stay). Null while that is read (the chat is drawn meanwhile). */
export function useIsOrchestrator(sessionId: string, agentSessions = true): boolean | null {
  const client = useClient();
  const binding = useQuery({ queryKey: keys.sessions.agent(sessionId), queryFn: async () => (await client.sessions.agent.get({ sessionId })).binding, retry: false });
  const own = useQuery({ queryKey: keys.sessions.get(sessionId), queryFn: () => client.sessions.get({ sessionId }), retry: false });
  // A refetch of a failed query reads as pending again: once the mode is known it stays (the route is keyed by the session).
  const known = useRef<boolean | null>(null);
  if (!(binding.isPending || own.isPending)) {
    known.current = binding.data?.agentId === ORCHESTRATOR_AGENT || (agentSessions && (own.data?.session.parentSessionId ?? null) !== null);
  }
  return known.current;
}
