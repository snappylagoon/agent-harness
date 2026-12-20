import { useEffect, useRef } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";

import { acquireSessionFeed } from "./SessionFeeds";
import type { SessionFeedChange } from "./SessionFeeds";

export function useSessionWatch(client: AgentClient, sessionId: string, onChange: (change?: SessionFeedChange) => void): void {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => acquireSessionFeed(client, sessionId, (change) => latest.current(change)), [client, sessionId]);
}
