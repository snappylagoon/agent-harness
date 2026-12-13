import { Channel, invoke } from "@tauri-apps/api/core";
import type { BrowserAdapter, BrowserFact } from "../features/browser/Contract";
/** One trusted-shell native channel; no global window events and no content IPC. */
export function nativeBrowser(): BrowserAdapter {
  const listeners = new Set<(fact: BrowserFact) => void>();
  const facts = new Channel<BrowserFact>();
  facts.onmessage = (fact) => { for (const listener of listeners) listener(fact); };
  const adapterId=crypto.randomUUID();
  let connection:Promise<void>|null=null;
  let pending: Promise<void> = Promise.resolve();
  return {
    command(command) {
      const next = pending.then(async () => {
        connection ??= invoke<void>("browser_connect", { adapterId, facts });
        await connection;
        await invoke<void>("browser_command", { adapterId, command });
      });
      pending = next.catch(() => undefined);
      return next;
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
