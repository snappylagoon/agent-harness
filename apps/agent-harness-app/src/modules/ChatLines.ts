import { useEffect, useState } from "react";

import { useClient } from "../client/ClientProvider";
import { viewOfTranscript } from "../feed/TurnView";
import { isTerminal } from "../feed/TurnStage";
import type { TurnView } from "../feed/TurnView";
import { readNewestTurns } from "../features/sessions/TranscriptReads";
import { acquireSessionFeed } from "../features/chat/SessionFeeds";


export type ChatLine = { readonly kind: "user" | "assistant" | "tool" | "error"; readonly id: string; readonly text: string };

export function linesOf(views: readonly TurnView[]): ChatLine[] {
  const lines: ChatLine[] = [];
  for (const view of views) {
    if (view.userText !== "") {
      lines.push({ kind: "user", id: view.userMessageId ?? `${view.turnId}:user`, text: view.userText });
    }
    view.parts.forEach((part, at) => {
      const tool = part.kind === "tool" ? view.tools[part.callId] : undefined;
      if (part.kind === "text") {
        lines.push({ kind: "assistant", id: `${view.turnId}:${at}`, text: part.text });
      } else if (tool !== undefined) {
        lines.push({ kind: "tool", id: tool.callId, text: tool.name });
      }
    });
    if (view.error !== null) {
      lines.push({ kind: "error", id: `${view.turnId}:error`, text: view.error });
    }
  }
  return lines;
}

const RUNNING_LOOK_MS = 400;
const NONE: readonly ChatLine[] = [];

export function useSessionLines(sessionId: string | null): readonly ChatLine[] {
  const client = useClient();
  const [lines, setLines] = useState<readonly ChatLine[]>(NONE);
  const [tick, setTick] = useState(0);
  useEffect(() => (sessionId === null ? undefined : acquireSessionFeed(client, sessionId, () => setTick((count) => count + 1))), [client, sessionId]);
  useEffect(() => {
    if (sessionId === null) {
      setLines(NONE);
      return undefined;
    }
    let alive = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      const session = await client.sessions.get({ sessionId });
      const timelineId = session.session.activeTimelineId;
      const transcript = await readNewestTurns(client, { sessionId, ...(timelineId === null || timelineId === undefined ? {} : { timelineId }) });
      if (alive) {
        const views = transcript.items.map(viewOfTranscript);
        setLines(linesOf(views));
        if (views.some((view) => !isTerminal(view.state))) {
          again = setTimeout(() => setTick((count) => count + 1), RUNNING_LOOK_MS);
        }
      }
    })().catch(() => undefined);
    return () => {
      alive = false;
      clearTimeout(again);
    };
  }, [client, sessionId, tick]);
  return sessionId === null ? NONE : lines;
}
