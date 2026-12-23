import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { preloadCodeEditor } from "../markdown/CodeFence";
import { readTranscript } from "./Transcript";

/** A read this young is not read again on a hover. */
export const PREFETCH_FRESH_MS = 30_000;

/** Reads the newest page of a session's transcript (and loads the code editor) ahead of the click, so the chat opens with no loading placeholder. */
export function usePrefetchTranscript(): (sessionId: string) => void {
  const client = useClient();
  const queries = useQueryClient();
  return useCallback((sessionId: string): void => {
    preloadCodeEditor();
    void queries.prefetchQuery({ queryKey: keys.sessions.thread(sessionId, null), staleTime: PREFETCH_FRESH_MS, queryFn: () => readTranscript(client, sessionId, null, undefined) });
  }, [client, queries]);
}
