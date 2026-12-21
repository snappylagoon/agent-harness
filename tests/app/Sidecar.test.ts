import { expect,test } from "bun:test";
import { ManagedSidecarManager } from "@agent-harness/app/sidecar/Managed";
import { connectManagedDesktop } from "@agent-harness/app/connection/Managed";
import type { ManagedDesktopOffer,ManagedDesktopPort } from "@agent-harness/app/sidecar/Managed";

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
