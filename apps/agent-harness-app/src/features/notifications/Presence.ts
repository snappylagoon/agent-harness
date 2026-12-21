import { useEffect, useRef, useState } from "react";

import { useClient } from "../../client/ClientProvider";
import { clientIdOfWindow } from "./Notifications";
import { IDLE, TypingEventType, setTypingSession, typingStep } from "./Typing";
import type { TypingState } from "./Typing";


export type Viewer = { readonly personId: string; readonly clientId: string; readonly focused: boolean; readonly typing: boolean };

const FIRST_PAUSE_MS = 1_000;
const LONGEST_PAUSE_MS = 30_000;

export function usePresenceViewers(sessionId: string | null): readonly Viewer[] {
  const client = useClient();
  const [viewers, setViewers] = useState<readonly Viewer[]>([]);
  useEffect(() => {
    setViewers([]);
    if (sessionId === null) {
      return;
    }
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const open = async (): Promise<void> => {
      try {
        for await (const event of client.presence.watch({ sessionId }, { signal: abort.signal })) {
          attempt = 0;
          const own = clientIdOfWindow();
          setViewers((event as { viewers: readonly Viewer[] }).viewers.filter((one) => one.clientId !== own));
        }
      } catch {
      }
      if (!abort.signal.aborted) {
        attempt += 1;
        timer = setTimeout(() => void open(), Math.min(LONGEST_PAUSE_MS, FIRST_PAUSE_MS * 2 ** Math.min(attempt - 1, 5)));
      }
    };
    void open();
    return () => {
      abort.abort();
      clearTimeout(timer);
      setViewers([]);
    };
  }, [client, sessionId]);
  return viewers;
}

export function useTypingReporter(sessionId: string | null, draft: string): () => void {
  const client = useClient();
  const state = useRef<TypingState>(IDLE);
  const send = (typing: boolean): void => {
    setTypingSession(typing ? sessionId : null);
    const focused = typeof document.hasFocus === "function" ? document.hasFocus() : true;
    void client.presence
      .set({ clientId: clientIdOfWindow(), visible: document.visibilityState === "visible", focusedSessionId: focused ? sessionId : null, typing: focused && typing })
      .catch(() => undefined);
  };
  const latest = useRef(send);
  latest.current = send;
  const stop = (): void => {
    const next = typingStep(state.current, { type: TypingEventType.Stop });
    state.current = next.state;
    if (next.report !== null) {
      latest.current(next.report);
    }
  };
  const stopRef = useRef(stop);
  stopRef.current = stop;
  useEffect(() => {
    if (sessionId === null) {
      return;
    }
    const next = typingStep(state.current, draft.trim() === "" ? { type: TypingEventType.Stop } : { type: TypingEventType.Text, now: Date.now() });
    state.current = next.state;
    if (next.report !== null) {
      latest.current(next.report);
    }
  }, [draft, sessionId]);
  useEffect(() => () => stopRef.current(), [sessionId]);
  return stop;
}
