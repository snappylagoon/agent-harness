import { createContext, useContext } from "react";
import type { AgentClient } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";

export type BoardClient = Pick<AgentClient, "issues" | "milestones" | "sessions">;
const scoped = createContext<BoardClient | null>(null);
export const BoardClientProvider = scoped.Provider;

export function useBoardClient(): BoardClient {
  const client = useClient();
  return useContext(scoped) ?? client;
}
