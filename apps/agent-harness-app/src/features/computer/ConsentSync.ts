import type { AgentClient } from "@agent-harness/client-sdk";
import { currentComputerPrefs, subscribeComputerPrefs } from "./ComputerPrefs";

export function createConsentSync(client: AgentClient) {
  let bound = false;
  const send = async (): Promise<void> => {
    try { await client.computer.consent.screenshots({ enabled: currentComputerPrefs().screenshotsToModel }); } catch {  }
  };
  const stopListening = subscribeComputerPrefs(() => { if (bound) void send(); });
  return {
    async bound(): Promise<void> { bound = true; await send(); },
    unbound(): void { bound = false; },
    stop(): void { bound = false; stopListening(); },
  };
}
