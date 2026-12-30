import { expect,test } from "bun:test";
import { ManagedSidecarManager } from "@agent-harness/app/sidecar/Managed";
import { connectManagedDesktop } from "@agent-harness/app/connection/Managed";
import type { ConnectProgress } from "@agent-harness/app/connection/Connect";
import type { ManagedDesktopConnectionPort,ManagedDesktopEvent,ManagedDesktopOffer,ManagedDesktopPort } from "@agent-harness/app/sidecar/Managed";

const offer=():ManagedDesktopOffer=>({version:1,clientTier:"desktop",connectionRef:"connection-fixture",generation:1,process:{pid:2,createdAt:"123"},owner:{pid:1,createdAt:"122"},sourceGeneration:1,leaseGeneration:1,artifactDigest:"a".repeat(64),buildId:"fixture",context:{kind:"bootstrap"}});
test.each([
  ["managed_desktop_reviewed_bootstrap_unconfirmed", " (managed_desktop_reviewed_bootstrap_unconfirmed)"],
  ["opaque transport detail", ""],
])("startup reports the failed connection stage with sanitized detail", async (failure, detail) => {
  const unused = () => { throw new Error("unexpected engine call"); };
  await expect(connectManagedDesktop({
    async connect() { throw failure; },
    bootstrap: unused, resolve: unused, observe: unused, acknowledge: unused, shutdown: unused,
  }, () => {})).rejects.toMatchObject({
    message: "managed_desktop_unavailable",
    log: [`Startup failed during native connection${detail}.`],
  });
});
function fixture(){
  let resolveCalls=0,shutdownCalls=0,ackCalls=0;let resume!:()=>void;let observed:ManagedDesktopOffer|undefined;
  const port:ManagedDesktopPort={async bootstrap(){return offer();},async resolve(input){resolveCalls++;observed=structuredClone(input);await new Promise<void>((done)=>{resume=done;});throw new Error("synthetic_unavailable");},async observe(){return{phase:"probation",acceptedUserWrites:false,releaseConfirmed:false};},async acknowledge(input){ackCalls++;return input;},async shutdown(){shutdownCalls++;}};
  return{manager:new ManagedSidecarManager(port),resume:()=>resume(),observed:()=>observed,counts:()=>({resolveCalls,shutdownCalls,ackCalls})};
}
test("duplicate connection verification shares work and snapshots nested native owner identity",async()=>{
  const f=fixture();const original=offer();const input={...original,owner:{...original.owner},process:{...original.process}};const first=f.manager.verify(input);const second=f.manager.verify(input);const results=Promise.allSettled([first,second]);await Promise.resolve();
  input.owner.createdAt="forged";input.process.pid=99;
  f.resume();expect((await results).map(result=>result.status)).toEqual(["rejected","rejected"]);
  expect(f.observed()?.owner.createdAt).toBe("122");expect(f.observed()?.process.pid).toBe(2);expect(f.counts()).toEqual({resolveCalls:1,shutdownCalls:0,ackCalls:0});await f.manager.close();
});
test.each(["api_fixture","unknown"] as const)("desktop connection refuses %s client authority before endpoint resolution",async(tier)=>{
  const f=fixture();await expect(Promise.resolve().then(()=>f.manager.verify({...offer(),clientTier:tier as "api_fixture"}))).rejects.toThrow();expect(f.counts().resolveCalls).toBe(0);await f.manager.close();
});
test("page close cancels pending connection without stopping native custody or issuing an ACK",async()=>{
  const f=fixture();const pending=f.manager.verify(offer());await Promise.resolve();await f.manager.close();f.resume();await expect(pending).rejects.toThrow();expect(f.manager.phase).toBe("closed");expect(f.counts()).toEqual({resolveCalls:1,shutdownCalls:0,ackCalls:0});
});
test.each(["resolve","admission","health"] as const)("continuity diagnostic retains only the failed %s stage and never acknowledges",async(stage)=>{
  let acknowledgements=0;
  const unavailable=()=>{throw new Error("synthetic-private-value-must-not-be-projected");};
  const port:ManagedDesktopPort={async bootstrap(){return offer();},async resolve(){if(stage==="resolve")unavailable();return{baseUrl:"http://127.0.0.1:12345",token:"synthetic-private-value-must-not-be-projected"};},async observe(){if(stage==="admission")unavailable();return{phase:"probation",acceptedUserWrites:false,releaseConfirmed:false};},async acknowledge(input){acknowledgements++;return input;},async shutdown(){unavailable();}};
  const manager=new ManagedSidecarManager(port,{fetch:Object.assign(async()=>unavailable(),{preconnect:fetch.preconnect})});
  await expect(manager.start()).rejects.toThrow("managed_desktop_continuity_unconfirmed");expect(manager.failureStep).toBe(stage);expect(acknowledgements).toBe(0);await manager.close();
});
function fakeHost(){
  const server=Bun.serve({hostname:"127.0.0.1",port:0,fetch:()=>Response.json({ok:true,data:{buildId:"fixture"}})});
  expect(server.url.hostname).toBe("127.0.0.1");
  let current=offer();let receive!:(event:ManagedDesktopEvent)=>void;const progress:ConnectProgressLog[]=[];
  const port:ManagedDesktopConnectionPort={async bootstrap(){return current;},async resolve(){return{baseUrl:server.url.origin,token:"t"};},async observe(){return{phase:"open",acceptedUserWrites:true,releaseConfirmed:true};},async acknowledge(input){return input;},async shutdown(){},async connect(fn){receive=fn;return async()=>undefined;}};
  const until=async(check:()=>boolean)=>{for(let i=0;i<200&&!check();i++)await new Promise((done)=>setTimeout(done,5));expect(check()).toBe(true);};
  return{port,progress,emit:(event:ManagedDesktopEvent)=>receive(event),replaceHost:(generation:number)=>{current={...offer(),generation,process:{pid:20+generation,createdAt:"200"}};return current;},until,stop:()=>server.stop(true),report:(status:ConnectProgressLog)=>{progress.push(status);}};
}
type ConnectProgressLog=Parameters<ConnectProgress>[0];
async function readyHost(){
  const host=fakeHost();const first=offer();
  const pending=connectManagedDesktop(host.port,host.report);await host.until(()=>host.progress.some((status)=>status.phase==="starting"&&status.step==="health"));
  host.emit({kind:"offer",revision:1,offer:first});host.emit({kind:"released",revision:2,offer:first});
  return{host,connection:await pending};
}
test("a restarted host is rebound on the same client: the swap goes pending, then provided",async()=>{
  const{host,connection}=await readyHost();const swapEvents:string[]=[];connection.swap!.onChange((event)=>swapEvents.push(event));
  host.emit({kind:"restarted"});const next=host.replaceHost(2);
  host.emit({kind:"offer",revision:1,offer:next});host.emit({kind:"released",revision:2,offer:next});
  await host.until(()=>swapEvents.length===2);
  expect(swapEvents).toEqual(["pending","provided"]);expect(connection.client).toBeDefined();expect(connection.swap!.pending()).toBe(false);
  await connection.dispose();host.stop();
});
test("a lower revision without restarted is still ignored",async()=>{
  const{host,connection}=await readyHost();const swapEvents:string[]=[];connection.swap!.onChange((event)=>swapEvents.push(event));
  const next=host.replaceHost(2);host.emit({kind:"offer",revision:1,offer:next});host.emit({kind:"released",revision:2,offer:next});
  await new Promise((done)=>setTimeout(done,50));
  expect(swapEvents).toEqual([]);await connection.dispose();host.stop();
});
test("failed after ready reports the continuity failure to the progress channel",async()=>{
  const{host,connection}=await readyHost();
  host.emit({kind:"failed",code:"owner_unconfirmed"});
  expect(host.progress.at(-1)).toMatchObject({phase:"failed",reason:"Managed desktop continuity is unconfirmed"});
  await connection.dispose();host.stop();
});
