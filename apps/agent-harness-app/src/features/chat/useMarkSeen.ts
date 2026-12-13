import { useEffect, useState } from "react";

import { useClient } from "../../client/ClientProvider";
import { markSeenAllowed } from "../attention/Attention";
import { usePane } from "../layout/PaneContext";

// Opening a session marks it seen for the caller (`sessions.mark_seen`), so its done delegates read as idle for that person. One call per
// open (the session id changing is a new open), fire and forget: a failure is logged and never reaches the screen. In a dock only the focused
// pane marks (a pane that streams in the background is not being read), and only while the window has focus and is visible: a pane gaining
// focus, or the window regaining focus on the focused pane, is an open.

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

export function useMarkSeen(sessionId: string): void {
  const client = useClient();
  const pane = usePane();
  const attended = useWindowAttended();
  // the single chat page (no pane) marks as it always did; the window half applies to the dock's panes
  const allowed = pane.paneId === null ? pane.focused : markSeenAllowed({ paneFocused: pane.focused, windowFocused: attended, visible: attended });
  useEffect(() => {
    if (!allowed) {
      return;
    }
    client.sessions.markSeen({ sessionId }).catch((error: unknown) => {
      console.warn(`sessions.mark_seen failed for ${sessionId}`, error);
    });
  }, [client, sessionId, allowed]);
}
