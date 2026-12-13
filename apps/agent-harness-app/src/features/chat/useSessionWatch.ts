import { useEffect, useRef } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";

import { acquireSessionFeed } from "./SessionFeeds";

// Hold the shared feed of the session (`SessionFeeds.ts`) and call `onChange` for each change. This is how a turn the ENGINE starts shows up at
// once: a delegate that finishes while the lead is idle makes a `job_result` turn, and the chat did not start it, so nothing else tells the page.
export function useSessionWatch(client: AgentClient, sessionId: string, onChange: () => void): void {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => acquireSessionFeed(client, sessionId, () => latest.current()), [client, sessionId]);
}
