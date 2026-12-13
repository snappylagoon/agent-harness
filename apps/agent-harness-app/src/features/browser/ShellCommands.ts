import {EventType,MemoryBus} from "@agent-harness/event-bus";
import type {Bus} from "@agent-harness/event-bus";
import {newId} from "@agent-harness/core/BrowserInput";
import type {BrowserIdentity} from "./Contract";
import {DockCommand} from "../layout/Constants";
export const NativeShellCommandKind={Palette:"toggle_palette",Sidebar:"toggle_sidebar",Dock:"dock"} as const;
export type NativeShellCommandKind=typeof NativeShellCommandKind[keyof typeof NativeShellCommandKind];
type Source={registrationId:string;requested:number;applied:Map<NativeShellCommandKind,number>};
/** Live-only, app-local command bus. Active instance registration rejects queued commands after disposal. */
export function createNativeShellCommands(bus:Bus=new MemoryBus({retention:{maxEvents:64}})){
 const sources=new Map<string,Source>();
 return {
  register(identity:BrowserIdentity){
   const source:Source={registrationId:newId(),requested:0,applied:new Map()};sources.set(identity.instanceId,source);
   return {
    request(kind:NativeShellCommandKind,seq:number,dockCommand?:DockCommand):Promise<void>{
     if(sources.get(identity.instanceId)!==source||!Number.isSafeInteger(seq)||seq<=source.requested)return Promise.resolve();
     source.requested=seq;
     return bus.publish({type:EventType.UiNativeShellCommandRequested,source:"app",subject:null,data:{kind,instance_id:identity.instanceId,registration_id:source.registrationId,native_seq:seq,...(dockCommand?{dock_command:dockCommand}:{})}});
    },
    stop(){if(sources.get(identity.instanceId)===source)sources.delete(identity.instanceId);},
   };
  },
  listen(kind:NativeShellCommandKind,apply:(command?:DockCommand)=>void):()=>void{
   // A newly mounted owner starts live; commands issued before this subscription are cancelled, including delayed duplicates.
   for(const source of sources.values())source.applied.set(kind,Math.max(source.applied.get(kind)??0,source.requested));
   const abort=new AbortController();const stream=bus.subscribe([EventType.UiNativeShellCommandRequested],{signal:abort.signal});
   void(async()=>{for await(const event of stream){
    if(abort.signal.aborted||"kind"in event||event.source!=="app"||event.data.kind!==kind)continue;
    const data=event.data,source=typeof data.instance_id==="string"?sources.get(data.instance_id):undefined;
    if(!source||source.registrationId!==data.registration_id||typeof data.native_seq!=="number"||!Number.isSafeInteger(data.native_seq)||data.native_seq>source.requested||data.native_seq<=(source.applied.get(kind)??0))continue;
    const command=typeof data.dock_command==="string"&&(Object.values(DockCommand) as string[]).includes(data.dock_command)?data.dock_command as DockCommand:undefined;
    if(kind===NativeShellCommandKind.Dock&&!command)continue;
    source.applied.set(kind,data.native_seq);apply(command);
   }})();
   return()=>abort.abort();
  },
 };
}
export const nativeShellCommands=createNativeShellCommands();
