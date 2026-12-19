import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { markSeenAllowed } from "../attention/Attention";
import { usePane } from "../layout/PaneContext";

// Opening a session marks it seen for the caller (`sessions.mark_seen`), so its done delegates read as idle and its sidebar unseen dot clears for
// that person. One call per open (the session id changing is a new open), plus one when a live turn finishes while the person is already viewing
// the session; fire and forget: a failure is logged and never reaches the screen. In a dock only the focused pane marks (a pane that streams in
// the background is not being read), and only while the window has focus and is visible: a pane gaining focus, or the window regaining focus on
// the focused pane, is an open.

const windowIsFocused = (): boolean => (typeof document.hasFocus === "function" ? document.hasFocus() : true);
const windowIsVisible = (): boolean => document.visibilityState !== "hidden";

function useWindowAttended(): boolean {
  const [attended, setAttended] = useState(() => windowIsFocused() && windowIsVisible());
  useEffect(() => {
    const update = (): void => setAttended(windowIsFocused() && windowIsVisible());
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return attended;
}

export function useMarkSeen(sessionId: string, running = false): void {
  const client = useClient();
  const queries = useQueryClient();
  const pane = usePane();
  const attended = useWindowAttended();
  // the single chat page (no pane) marks as it always did; the window half applies to the dock's panes
  const allowed = pane.paneId === null ? pane.focused : markSeenAllowed({ paneFocused: pane.focused, windowFocused: attended, visible: attended });
  const mark = (): void => {
    client.sessions
      .markSeen({ sessionId })
      .then(() => {
        void queries.invalidateQueries({ queryKey: keys.sessions.attentionAll, refetchType: "active" });
      })
      .catch((error: unknown) => {
        console.warn(`sessions.mark_seen failed for ${sessionId}`, error);
      });
  };
  useEffect(() => {
    if (!allowed) {
      return;
    }
    mark();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, queries, sessionId, allowed]);

  const prev = useRef<{ sessionId: string; running: boolean }>({ sessionId, running });
  useEffect(() => {
    const finishedWhileOpen = prev.current.sessionId === sessionId && prev.current.running && !running;
    prev.current = { sessionId, running };
    if (finishedWhileOpen && allowed) {
      mark();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, running, allowed]);
}
