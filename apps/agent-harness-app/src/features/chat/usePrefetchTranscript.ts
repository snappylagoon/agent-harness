import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { readTranscript } from "./Transcript";

/** A read this young is not read again on a hover. */
export const PREFETCH_FRESH_MS = 30_000;

/** Reads the newest page of a session's transcript ahead of the click, so the chat opens with no loading placeholder. */
export function usePrefetchTranscript(): (sessionId: string) => void {
  const client = useClient();
  const queries = useQueryClient();
  return useCallback((sessionId: string): void => {
    void queries.prefetchQuery({ queryKey: keys.sessions.thread(sessionId, null), staleTime: PREFETCH_FRESH_MS, queryFn: ({ signal }) => readTranscript(client, sessionId, null, undefined, signal) });
  }, [client, queries]);
}
