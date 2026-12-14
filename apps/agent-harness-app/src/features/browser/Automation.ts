import type { BrowserControllerIdentity, BrowserAction, BrowserActionReceipt } from "@agent-harness/protocol/BrowserAutomation";
import {BrowserActionPhase,BrowserActionOutcome} from "@agent-harness/protocol/BrowserAutomation";
import {EventType} from "@agent-harness/event-bus";
import type {AgentClient} from "@agent-harness/client-sdk";
import { dockScope } from "../layout/useDockKeys";
import { getLayout, updateLayout } from "../layout/LayoutStore";
import { closePane, splitActive } from "../layout/Layout";
import { Axis, PaneKind, layoutKey } from "../layout/Constants";
import type { LayoutScope } from "../layout/Layout";

/** Nonsecret allocation metadata. The immutable authoritative request stays native. */
export interface BrowserPreparation { readonly identity: BrowserControllerIdentity; readonly actionId:string; readonly action:BrowserAction; readonly scopeKey:string; readonly deadlineAt:number }
export interface BrowserAutomationPort {
  prepare(actionId:string):Promise<BrowserPreparation>;
  perform(actionId:string):Promise<BrowserActionReceipt>;
  cancel(actionId:string):Promise<void>;
  revokeGrant(grantId:string):Promise<void>;
  takeover(instanceId:string):Promise<void>;
  reset():Promise<void>;
}
export interface AutomationBinding { readonly instanceId:string; readonly scopeKey:string; readonly actionId:string }
const bindings=new Map<string,AutomationBinding>();
const listeners=new Set<()=>void>();
const key=(scopeKey:string,paneId:string):string=>JSON.stringify([scopeKey,paneId]);
export const subscribeAutomation=(listener:()=>void):(()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
export const automationBinding=(scopeKey:string,paneId:string):AutomationBinding|undefined=>bindings.get(key(scopeKey,paneId));
const notify=():void=>{for(const listener of listeners)listener();};

/** One consumer owned by the existing app bus subscription. Events carry IDs
 * only. Claimed work is consumed once and never replayed on reconnect. */
export function createBrowserActionConsumer(port:BrowserAutomationPort){
  const consumed=new Set<string>();
  const active=new Map<string,AbortController>();
  const panes=new Map<string,{scope:LayoutScope;paneId:string;bindingKey:string}>();
  let generation=0,stopped=false;
  let queue:Promise<void>=Promise.resolve();
  const cancel=(actionId:string):void=>{if(!consumed.has(actionId))return;active.get(actionId)?.abort();void port.cancel(actionId).catch(()=>undefined);};
  const enqueue=(actionId:string):void=>{
    if(stopped||consumed.has(actionId)||consumed.size>=256)return;
    consumed.add(actionId);const abort=new AbortController();active.set(actionId,abort);const started=generation;
    queue=queue.then(async()=>{
      if(stopped||abort.signal.aborted||generation!==started)return;
      let timeout:ReturnType<typeof setTimeout>|undefined;
      try{
        const prepared=await port.prepare(actionId);
        if(stopped||abort.signal.aborted||generation!==started){cancel(actionId);return;}
        const left=prepared.deadlineAt-Date.now();if(left<=0){cancel(actionId);return;}
        timeout=setTimeout(()=>cancel(actionId),Math.min(left,30_000));
        const {identity}=prepared;
        if(prepared.action.kind==="open"){
          const scope=dockScope();
          if(!scope||!Object.values(getLayout(scope).panes).some(p=>p.kind===PaneKind.Chat&&p.sessionId===identity.sessionId)){
            cancel(actionId);return;
          }
          const doc=getLayout(scope);if(doc.panes[identity.paneId]!==undefined){cancel(actionId);return;}
          const bindingKey=key(layoutKey(scope.kind,scope.id),identity.paneId);
          bindings.set(bindingKey,{instanceId:identity.instanceId,scopeKey:prepared.scopeKey,actionId});
          panes.set(identity.instanceId,{scope,paneId:identity.paneId,bindingKey});
          updateLayout(scope,current=>splitActive(current,Axis.Row,identity.paneId,{kind:PaneKind.Browser,url:prepared.action.kind==="open"?prepared.action.url:undefined,title:"Browser"}));notify();
          // Pane allocation acknowledges its actual native Create before the
          // perform command. No layout timer or optimistic DOM readiness proof.
          await waitAllocation(actionId,abort.signal,prepared.deadlineAt);
        }else{
          const allocated=panes.get(identity.instanceId);
          if(!allocated||getLayout(allocated.scope).panes[identity.paneId]?.kind!==PaneKind.Browser){cancel(actionId);return;}
        }
        if(abort.signal.aborted||stopped||generation!==started){cancel(actionId);return;}
        const receipt=await port.perform(actionId);
        if(receipt.kind==="closed"){
          const p=panes.get(identity.instanceId);if(p){bindings.delete(p.bindingKey);panes.delete(identity.instanceId);updateLayout(p.scope,current=>closePane(current,p.paneId));notify();}
        }
      }catch{cancel(actionId);}finally{clearTimeout(timeout);active.delete(actionId);}
    });
  };
  const reset=():void=>{generation++;for(const id of active.keys())cancel(id);void port.reset().catch(()=>undefined);};
  return {enqueue,cancel,reset,stop():void{stopped=true;reset();for(const p of panes.values()){bindings.delete(p.bindingKey);updateLayout(p.scope,current=>closePane(current,p.paneId));}panes.clear();notify();}};
}

type Allocation={resolve:()=>void;reject:(reason:Error)=>void};
const allocations=new Map<string,Allocation>();
const ready=new Set<string>();
export function automationAllocated(actionId:string):void{const pending=allocations.get(actionId);if(pending){allocations.delete(actionId);pending.resolve();}else ready.add(actionId);}
function waitAllocation(actionId:string,signal:AbortSignal,deadline:number):Promise<void>{
  if(ready.delete(actionId))return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const cleanup=():void=>{clearTimeout(timer);signal.removeEventListener("abort",aborted);allocations.delete(actionId);};
    const aborted=():void=>{cleanup();reject(new Error("Native pane allocation cancelled"));};
    const timer=setTimeout(aborted,Math.max(0,deadline-Date.now()));
    if(signal.aborted){aborted();return;}
    signal.addEventListener("abort",aborted,{once:true});allocations.set(actionId,{resolve:()=>{cleanup();resolve();},reject});
  });
}

export interface BrowserActionFeed {
  fact(item:{readonly type?:unknown;readonly data?:unknown}):void;
  reconcile():void;
  disconnect():void;
  stop():void;
}
/** Host facts wake private claims; they never contain command authority. The
 * existing single bus owner supplies initial/reconnect/gap/disconnect signals. */
export function connectBrowserActions(client:AgentClient,port:BrowserAutomationPort):BrowserActionFeed{
  const consumer=createBrowserActionConsumer(port);
  const revisions=new Map<string,number>();
  let generation=0,stopped=false;
  const fresh=(key:string,revision:unknown):boolean=>{
    if(!Number.isSafeInteger(revision)||Number(revision)<1||Number(revision)<=(revisions.get(key)??0))return false;
    if(revisions.size>=1024&&!revisions.has(key))revisions.delete(revisions.keys().next().value!);
    revisions.set(key,Number(revision));return true;
  };
  const disconnect=():void=>{generation++;consumer.reset();};
  return {
    fact(item){
      if(stopped||!item.data||typeof item.data!=="object")return;
      const data=item.data as Record<string,unknown>;
      if(item.type===EventType.BrowserActionChanged&&typeof data.action_id==="string"&&fresh(`a:${data.action_id}`,data.revision)){
        if(data.state===BrowserActionPhase.Queued)consumer.enqueue(data.action_id);
        else if(data.state===BrowserActionPhase.Terminal&&(data.outcome===BrowserActionOutcome.Refused||data.outcome===BrowserActionOutcome.Uncertain))consumer.cancel(data.action_id);
      }else if(item.type===EventType.BrowserGrantChanged&&data.state==="revoked"&&typeof data.grant_id==="string"&&fresh(`g:${data.grant_id}`,data.revision)){
        void port.revokeGrant(data.grant_id).catch(()=>undefined);
      }
    },
    reconcile(){
      if(stopped)return;
      const current=++generation;
      const scope=dockScope();if(scope===null)return;
      const sessions=[...new Set(Object.values(getLayout(scope).panes).flatMap(p=>p.kind===PaneKind.Chat&&p.sessionId?[p.sessionId]:[]))].slice(0,16);
      for(const sessionId of sessions){
        void client.browser.actions.pending({sessionId,limit:50}).then(result=>{
          if(stopped||current!==generation)return;
          for(const item of result.items)if(item.state===BrowserActionPhase.Queued)consumer.enqueue(item.actionId);
        }).catch(()=>undefined);
      }
    },
    disconnect,
    stop(){stopped=true;generation++;consumer.stop();},
  };
}
