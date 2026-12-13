import { Channel, invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { newId } from "@agent-harness/core/BrowserInput";
import type { BrowserAdapter, BrowserFact } from "../features/browser/Contract";
/** One trusted-shell native channel; no global window events and no content IPC. */
export function nativeBrowser(): BrowserAdapter {
  const listeners = new Set<(fact: BrowserFact) => void>();
  const facts = new Channel<BrowserFact>();
  facts.onmessage = (fact) => { for (const listener of listeners) listener(fact); };
  const adapterId=newId();
  let connection:Promise<void>|null=null;
  let pending: Promise<void> = Promise.resolve();
  const adapter: BrowserAdapter = {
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
    async saveDownload(identity, requestId, filename) {
      // Only a shell button reaches this picker. A remote document cannot nominate a path.
      const path=await save({title:"Save browser download",defaultPath:filename});
      await adapter.command({...identity,kind:"resolve_download",requestId,path});
    },
  };
  return adapter;
}
