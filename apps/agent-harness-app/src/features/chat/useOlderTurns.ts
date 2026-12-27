import { useQueryClient } from "@tanstack/react-query";
import type { QueryKey } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";

import { readOlder } from "./Transcript";
import type { Transcript } from "./Transcript";

export type OlderTurns = {
  /** Turns older than the ones loaded are left on the host. */
  readonly more: boolean;
  readonly loading: boolean;
  readonly load: () => Promise<boolean>;
};

export function useOlderTurns(client: AgentClient, sessionId: string, timelineId: string | null, threadKey: QueryKey, data: Transcript | undefined): OlderTurns {
  const queries = useQueryClient();
  const running = useRef(false);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    const current = queries.getQueryData<Transcript>(threadKey);
    if (running.current || !current?.nextCursor) return false;
    running.current = true;
    setLoading(true);
    try {
      const older = await readOlder(client, sessionId, timelineId, current);
      if (older.nextCursor === current.nextCursor) return false;
      let applied = false;
      queries.setQueryData<Transcript>(threadKey, latest => {
        if (!latest || latest.timeline.id !== current.timeline.id || latest.nextCursor !== current.nextCursor) return latest;
        const added = older.items.slice(0, older.items.length - current.items.length);
        applied = true;
        return { ...latest, items: [...added, ...latest.items], nextCursor: older.nextCursor };
      });
      return applied;
    } catch {
      return false;
    } finally {
      running.current = false;
      setLoading(false);
    }
  }, [client, sessionId, timelineId, threadKey, queries]);
  return { more: data?.nextCursor != null, loading, load };
}
