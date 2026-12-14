import { Channel, invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { newId } from "@agent-harness/core/BrowserInput";
import type { BrowserAdapter, BrowserFact } from "../features/browser/Contract";
import { BrowserControllerIdentityWireSchema, BrowserActionWireSchema, BrowserActionReceiptWireSchema, browserActionReceipt } from "@agent-harness/protocol/BrowserAutomation";
import { fromWire } from "@agent-harness/protocol";
import type { BrowserPreparation } from "../features/browser/Automation";
/** One trusted-shell native channel; no global window events and no content IPC. */
export function nativeBrowser(): BrowserAdapter {
  const listeners = new Set<(fact: BrowserFact) => void>();
  const facts = new Channel<BrowserFact>();
  facts.onmessage = (fact) => { for (const listener of listeners) listener(fact); };
  const adapterId=newId();
  let connection:Promise<void>|null=null;
  let pending: Promise<void> = Promise.resolve();
  const adapter: BrowserAdapter = {
    automation:{
      async prepare(actionId){
        // A renderer channel rebind retires native surfaces and claims. Bind it
        // before obtaining the first private claim, never during its allocation.
        connection ??= invoke<void>("browser_connect", { adapterId, facts });
        await connection;
        const value=await invoke<{identity:unknown;action_id:string;action:unknown;scope_key:string;deadline_at:number}>("browser_control",{operation:{kind:"prepare",action_id:actionId}});
        const identity=fromWire(BrowserControllerIdentityWireSchema,BrowserControllerIdentityWireSchema.parse(value.identity));
        const action=fromWire(BrowserActionWireSchema,BrowserActionWireSchema.parse(value.action));
        if(value.action_id!==actionId||!value.scope_key.startsWith("automation-")||value.scope_key.length>128||!Number.isSafeInteger(value.deadline_at))throw new Error("Invalid private allocation metadata");
        return {identity,action,actionId,scopeKey:value.scope_key,deadlineAt:value.deadline_at} as BrowserPreparation;
      },
      async perform(actionId){
        const value=await invoke("browser_control",{operation:{kind:"perform",action_id:actionId}});
        return browserActionReceipt(fromWire(BrowserActionReceiptWireSchema,BrowserActionReceiptWireSchema.parse(value)));
      },
      async cancel(actionId){await invoke("browser_control",{operation:{kind:"cancel",action_id:actionId}});},
      async revokeGrant(grantId){await invoke("browser_control",{operation:{kind:"revoke_grant",grant_id:grantId}});},
      async takeover(instanceId){await invoke("browser_control",{operation:{kind:"takeover",instance_id:instanceId}});},
      async reset(){await invoke("browser_control",{operation:{kind:"reset"}});},
    },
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
