import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { viewOfTranscript, type TurnView } from "../../feed/TurnView";

/** The turns of a sub-agent's own session, read when its row is open and re-read slowly while it works (the bus has no tool event; a turn event refreshes it sooner). */
export const CHILD_POLL_MS = 10_000;
export function useChildTurns(sessionId: string | null, open: boolean, working: boolean): TurnView[] {
  const client = useClient();
  const query = useQuery({
    queryKey: keys.sessions.transcript(sessionId ?? "", null),
    queryFn: () => client.sessions.transcript({ sessionId: sessionId as string }),
    enabled: open && sessionId !== null,
    refetchInterval: working ? CHILD_POLL_MS : false,
    retry: false,
  });
  return useMemo(() => (query.data?.items ?? []).map(viewOfTranscript), [query.data]);
}
