import { useQueryClient } from "@tanstack/react-query";
import type { QueryKey } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";

import { TRANSCRIPT_STEP, readOlder, withOlder } from "./Transcript";
import type { Transcript } from "./Transcript";

export type OlderTurns = {
  /** Turns older than the ones loaded are left on the host. */
  readonly more: boolean;
  /** A page of them is being read. */
  readonly loading: boolean;
};

/**
 * The thread opens with its newest page; this keeps one step of older turns loaded behind the ones drawn, so "Show earlier
 * turns" (or a scroll up) finds them ready. It reads nothing more while a step is already waiting.
 */
export function useOlderTurns(client: AgentClient, sessionId: string, timelineId: string | null, threadKey: QueryKey, data: Transcript | undefined, waiting: number): OlderTurns {
  const queries = useQueryClient();
  const running = useRef(false);
  const [loading, setLoading] = useState(false);
  const more = data !== undefined && data.nextCursor !== null;

  const load = useCallback(async (): Promise<void> => {
    const current = queries.getQueryData<Transcript>(threadKey);
    if (running.current || current === undefined || current.nextCursor === null) return;
    running.current = true;
    setLoading(true);
    try {
      const older = await readOlder(client, sessionId, timelineId, current);
      queries.setQueryData<Transcript>(threadKey, (latest) => (latest === undefined ? older : withOlder(latest, older)));
    } catch {
      // The next change of the thread tries again; the turns already drawn stay.
    } finally {
      running.current = false;
      setLoading(false);
    }
  }, [client, sessionId, timelineId, threadKey, queries]);

  useEffect(() => {
    if (more && !loading && waiting < TRANSCRIPT_STEP) void load();
  }, [more, loading, waiting, load, data]);

  return { more, loading };
}
