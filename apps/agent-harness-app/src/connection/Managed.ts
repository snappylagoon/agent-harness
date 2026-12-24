import type { Connection,ConnectProgress } from "./Connect";
import { ManagedSidecarManager } from "../sidecar/Managed";
import type { ManagedDesktopConnectionPort } from "../sidecar/Managed";
import { deferred,withTimeout } from "@agent-harness/core/Async";

export async function connectManagedDesktop(native:ManagedDesktopConnectionPort,progress:ConnectProgress):Promise<Connection>{
  const manager=new ManagedSidecarManager(native,{timeoutMs:30000});
  const start=deferred<boolean>();const ready=deferred<Error|null>();
  const lifetime=new AbortController();let revision=0;let events=Promise.resolve();let disconnect:(()=>Promise<void>)|null=null;
  let step = "native connection";
  const failed=()=>{progress({phase:"failed",reason:"Managed desktop continuity is unconfirmed",log:manager.failureStep?[`Continuity check: ${manager.failureStep}`]:[]});ready.resolve(new Error("managed_desktop_unconfirmed"));};
  const dispose=async()=>{lifetime.abort();await withTimeout(3,async()=>await disconnect?.()).catch(()=>undefined);disconnect=null;await manager.close();};
  try{
    progress({phase:"starting",step:"spawn"});
    disconnect=await withTimeout(30,()=>native.connect((event)=>{
      if(lifetime.signal.aborted)return;
      if(event.kind==="failed"){failed();return;}
      if(event.kind==="restarted"){
        revision=0;
        events=events.then(async()=>{
          if(!await start.promise)throw new Error("managed_desktop_unconfirmed");lifetime.signal.throwIfAborted();
          manager.reconnect();await manager.start(lifetime.signal);
        }).catch(failed);
        return;
      }
      if(!Number.isSafeInteger(event.revision)||event.revision<=revision)return;revision=event.revision;
      events=events.then(async()=>{
        if(!await start.promise)throw new Error("managed_desktop_unconfirmed");lifetime.signal.throwIfAborted();
        await manager.verify(event.offer,lifetime.signal);
        if(event.kind==="released"){
          await manager.acceptReleased(event.offer,lifetime.signal);
          progress({phase:"ready",url:manager.swap.endpoint!().baseUrl});ready.resolve(null);
        }
      }).catch(failed);
    }).then(async(close)=>{if(lifetime.signal.aborted){await close();throw new Error("managed_desktop_closed");}return close;}),()=>new Error("managed_desktop_connect_unconfirmed"));
    step = "engine verification";
    try{await manager.start(lifetime.signal);start.resolve(true);}catch(error){start.resolve(false);throw error;}
    progress({phase:"starting",step:"health"});
    step = "release confirmation";
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{const error=await Promise.race([ready.promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("managed_desktop_release_unconfirmed")),30000);})]);if(error)throw error;}finally{clearTimeout(timer);}
    return {mode:"tauri",client:manager.client,ai:manager.ai,swap:manager.swap,label:"Local engine",dispose};
  }catch(error){
    const code = error instanceof Error ? error.message : error;
    const safeCode = typeof code === "string" && /^managed_desktop_[a-z_]{1,64}$/.test(code) ? code : null;
    const check = manager.failureStep ?? step;
    await dispose();
    throw Object.assign(new Error("managed_desktop_unavailable"), {
      log: [`Startup failed during ${check}${safeCode === null ? "" : ` (${safeCode})`}.`],
    });
  }
}
