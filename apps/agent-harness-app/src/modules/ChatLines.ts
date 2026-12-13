import { useEffect, useState } from "react";

import { useClient } from "../client/ClientProvider";
import { viewOfTranscript } from "../feed/TurnView";
import { isTerminal } from "../feed/TurnStage";
import type { TurnView } from "../feed/TurnView";
import { acquireSessionFeed } from "../features/chat/SessionFeeds";

// `api.chat.items`: the stored conversation of ONE session as typed lines. The session is the one of the pane the plugin is drawn in (or of the composer, or of the
// address when the plugin is in no pane), never "the focused chat": two panes of two sessions each give their own plugin their own lines. It reads the client directly (no query cache: an entry may be drawn where there is none)
// and reads again for each change of the session's shared feed, so a replaced chat pane keeps getting new lines.

export type ChatLine = { readonly kind: "user" | "assistant" | "tool" | "error"; readonly id: string; readonly text: string };

/** The lines of the turns, in order: what the person said, each answer text, each tool call by name, a failed turn's error. */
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

/**
 * The stored lines of `sessionId`, empty for none. Plain reads of the client (no query cache: a plugin entry may be drawn where there is none), read again for each
 * change of the session's shared feed.
 */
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
      const transcript = await client.sessions.transcript({ sessionId, ...(timelineId === null || timelineId === undefined ? {} : { timelineId }) });
      if (alive) {
        const views = transcript.items.map(viewOfTranscript);
        setLines(linesOf(views));
        // the feed announces changes of the session, not the end of a turn it did not start here: while a turn runs, look again soon
        if (views.some((view) => !isTerminal(view.state))) {
          again = setTimeout(() => setTick((count) => count + 1), RUNNING_LOOK_MS);
        }
      }
    })().catch(() => undefined); // a session that cannot be read has no lines
    return () => {
      alive = false;
      clearTimeout(again);
    };
  }, [client, sessionId, tick]);
  return sessionId === null ? NONE : lines;
}
