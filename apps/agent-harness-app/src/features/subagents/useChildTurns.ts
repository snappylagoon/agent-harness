import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import type { AssignmentResult } from "../../feed/Reducer";
import { TRANSCRIPT_WINDOW, TURN_TAIL } from "../chat/Transcript";
import { readNewestTurns } from "../sessions/TranscriptReads";
import { viewOfTranscript, type TurnView } from "../../feed/TurnView";

export const CHILD_POLL_MS = 10_000;
export function useChildTurns(sessionId: string | null, open: boolean, working: boolean): TurnView[] {
  const client = useClient();
  const query = useQuery({
    queryKey: [...keys.sessions.transcript(sessionId ?? "", null), "newest"],
    queryFn: () => readNewestTurns(client, { sessionId: sessionId as string, limit: TRANSCRIPT_WINDOW, lean: true, tail: TURN_TAIL }),
    enabled: open && sessionId !== null,
    refetchInterval: working ? CHILD_POLL_MS : false,
    retry: false,
  });
  return useMemo(() => (query.data?.items ?? []).map(viewOfTranscript), [query.data]);
}

export function useReportTurn(report: AssignmentResult, open: boolean) {
  const client = useClient();
  const { session_id: sessionId, job_id: reportId, call_id: launchCallId } = report;
  return useQuery({
    queryKey: keys.sessions.reportTurn(sessionId, reportId),
    enabled: open && sessionId !== null,
    queryFn: async ({ signal }) => {
      if (sessionId === null) return null;
      // Follow-up reports use the completed turn ID. Jobs report the launch turn.
      if (launchCallId === null) return (await client.turns.get({ sessionId, turnId: reportId }, { signal })).turn;
      const { items: timelines } = await client.sessions.timelines({ sessionId }, { signal });
      const root = timelines.find((timeline) => timeline.parentTimelineId === null);
      if (root === undefined) return null;
      const { items } = await client.sessions.transcript({ sessionId, timelineId: root.id, limit: 1, lean: true, tail: 1 }, { signal });
      return items[0]?.turn ?? null;
    },
    retry: false,
  }).data;
}
