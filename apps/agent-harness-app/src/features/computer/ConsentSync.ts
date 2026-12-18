import type { AgentClient } from "@agent-harness/client-sdk";
import { currentComputerPrefs, subscribeComputerPrefs } from "./ComputerPrefs";

/**
 * Tells the host the person's flag "send screenshots to the model" while this app is open.
 * The host keeps it in memory, off by default, and clears it when the controller unbinds: so it is sent after every bind and on every change.
 * A failed call changes nothing (the host stays off) and is retried at the next bind.
 */
export function createConsentSync(client: AgentClient) {
  let bound = false;
  const send = async (): Promise<void> => {
    try { await client.computer.consent.screenshots({ enabled: currentComputerPrefs().screenshotsToModel }); } catch { /* retried at the next bind */ }
  };
  const stopListening = subscribeComputerPrefs(() => { if (bound) void send(); });
  return {
    /** The controller is bound on the host: send the flag now. */
    async bound(): Promise<void> { bound = true; await send(); },
    /** The controller is unbound or reset: changes wait for the next bind. */
    unbound(): void { bound = false; },
    stop(): void { bound = false; stopListening(); },
  };
}
