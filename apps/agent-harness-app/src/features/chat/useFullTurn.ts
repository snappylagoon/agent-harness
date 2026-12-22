import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { viewOfTranscript } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";
import { useAnyDrawerOpen } from "./WorkDrawerState";

/**
 * A turn read lean has its long tool results clipped. The first time a work drawer of the turn opens, the whole turn is
 * read once (`turns.get`, nothing clipped) and its tool views replace the clipped ones; until then, and while the read
 * runs, the clipped text and its note show. A settled turn does not change, so the read is kept.
 */
export function useFullTurn(sessionId: string, view: TurnView): TurnView {
  const client = useClient();
  const wanted = useAnyDrawerOpen(view.turnId);
  const full = useQuery({
    queryKey: keys.sessions.turnFull(sessionId, view.turnId),
    enabled: wanted,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => viewOfTranscript(await client.turns.get({ sessionId, turnId: view.turnId })),
  });
  return useMemo(() => (full.data === undefined ? view : { ...view, tools: full.data.tools, clipped: false }), [view, full.data]);
}
