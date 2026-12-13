import { createContext, useContext } from "react";
import type { ReactNode } from "react";

import type { AgentClient, AiClient } from "@agent-harness/client-sdk";

import type { ConnectionPlan } from "../connection/Plan";
import type { SwapChannel } from "../connection/Swap";

// The one way a screen reaches the backend: `useClient()`. A screen never builds a client, reads the URL or the token, and never
// imports a Tauri package; it gets an `AgentClient` and does not know whether it is over REST, a sidecar or the demo's fake.

export type ClientContextValue = {
  readonly client: AgentClient;
  /** The model API; a test host may leave it out. */
  readonly ai?: AiClient;
  /** The handover channel, when the connection has one. */
  readonly swap?: SwapChannel;
  readonly mode: ConnectionPlan["mode"];
  /** Where the data comes from, for the status bar. */
  readonly label: string;
};

const ClientContext = createContext<ClientContextValue | null>(null);

export function ClientProvider({ value, children }: { value: ClientContextValue; children: ReactNode }) {
  return <ClientContext.Provider value={value}>{children}</ClientContext.Provider>;
}

export function useConnection(): ClientContextValue {
  const value = useContext(ClientContext);
  if (value === null) {
    throw new Error("useClient was called outside a ClientProvider");
  }
  return value;
}

export function useClient(): AgentClient {
  return useConnection().client;
}

export function useAi(): AiClient {
  const ai = useConnection().ai;
  if (ai === undefined) {
    throw new Error("useAi: this connection has no model API client");
  }
  return ai;
}
