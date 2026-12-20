import { createContext, useContext, useEffect } from "react";
import type { ReactNode } from "react";

import type { AgentClient, AiClient } from "@agent-harness/client-sdk";

import type { ConnectionPlan } from "../connection/Plan";
import type { SwapChannel } from "../connection/Swap";
import { clientReporter, reportingFetch } from "../lib/ClientReport";


export type ClientContextValue = {
  readonly client: AgentClient;
  readonly ai?: AiClient;
  readonly swap?: SwapChannel;
  readonly mode: ConnectionPlan["mode"];
  readonly label: string;
};

const ClientContext = createContext<ClientContextValue | null>(null);

export function ClientProvider({ value, children }: { value: ClientContextValue; children: ReactNode }) {
  useEffect(() => {
    const sdk = value.client;
    if (typeof sdk.client?.log !== "function") {
      return undefined;
    }
    clientReporter.attach((events) => sdk.client.log({ events: [...events] }));
    const inner = globalThis.fetch;
    globalThis.fetch = reportingFetch(inner);
    return () => {
      globalThis.fetch = inner;
    };
  }, [value.client]);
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
