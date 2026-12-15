import { afterEach, expect,test } from "bun:test";
import { privateBrowserLifecycle } from "@agent-harness/api";
import { createBrowserNativeAssertion } from "@agent-harness/api/native/BrowserCustody";
import { BrowserOwnerPlatform, BrowserOwnerTransport, ENGINE_CAPABILITIES_BY_PLATFORM, EngineCapability, browserOwnerPlatform } from "@agent-harness/protocol/BrowserDriverCodes";
import { DRAIN_ID, OWNER_CREATED_AT, OWNER_PID, OWNER_PLATFORMS, createFakeOwner, frameOf, type FakeOwner } from "./BrowserOwnerFake";

const bootstrap=()=>({controllerInstanceId:"native-fixture",controllerEpoch:1,capability:"a".repeat(64)});
function fixture(native:(value:ReturnType<typeof bootstrap>)=>Promise<boolean>){
  const installs:ReturnType<typeof bootstrap>[]=[];
  const bridge={install(value:ReturnType<typeof bootstrap>){installs.push({...value});},revoke(){},async assert(reference:{controllerInstanceId:string;controllerEpoch:number}){return{active:true,...reference};}};
  return{installs,lifecycle:privateBrowserLifecycle(bridge,native)};
}
test("private install measures an immutable input before awaiting native custody",async()=>{
  let release!:(active:boolean)=>void;let measured:ReturnType<typeof bootstrap>|undefined;
  const f=fixture(async(value)=>{measured=value;return await new Promise<boolean>((resolve)=>{release=resolve;});});
  const input=bootstrap();const pending=f.lifecycle.install(input,AbortSignal.timeout(1000));input.capability="b".repeat(64);input.controllerEpoch=2;
  release(true);await pending;expect(f.installs).toEqual([bootstrap()]);expect(measured?.capability).toBe(bootstrap().capability);
});
test.each(["native_refusal","cancel","revoke"] as const)("%s during native custody cannot install a browser capability",async(kind)=>{
  let release!:(active:boolean)=>void;const f=fixture(async()=>await new Promise<boolean>((resolve)=>{release=resolve;}));
  const controller=new AbortController();const value=bootstrap();const pending=f.lifecycle.install(value,controller.signal);
  if(kind==="cancel")controller.abort();if(kind==="revoke")f.lifecycle.revoke(value);release(kind!=="native_refusal");
  await expect(pending).rejects.toThrow();expect(f.installs).toHaveLength(0);
});

const owners:FakeOwner[]=[];
const owner=async(platform:BrowserOwnerPlatform)=>{const value=await createFakeOwner(platform);owners.push(value);return value;};
afterEach(async()=>{await Promise.all(owners.splice(0).map(value=>value.dispose()));});
const create=(f:FakeOwner,encoded=f.encoded(),platform=f.nodePlatform)=>createBrowserNativeAssertion(encoded,{platform,spawnHelper:f.spawnHelper});
const input=bootstrap();

test.each(OWNER_PLATFORMS)("%s: a valid owner is accepted and asserted through the shared helper protocol",async(platform)=>{
  const f=await owner(platform);const native=await create(f);
  expect(await native(input)).toBe(true);
  expect(f.calls).toEqual([{program:f.program,args:["--owner-request",f.endpoint,String(OWNER_PID),OWNER_CREATED_AT,"3000"],frame:frameOf(input.controllerInstanceId,1,input.capability),env:{}}]);
});
test.each(OWNER_PLATFORMS)("%s: a stale epoch is not active and cleanup mode sends its own frame",async(platform)=>{
  const f=await owner(platform);const native=await create(f);
  expect(await native({...input,controllerEpoch:2})).toBe(false);
  f.calls.length=0;expect(await native(input,"cleanup")).toBe(true);
  expect(f.calls[0]?.frame).toBe(frameOf(input.controllerInstanceId,1,input.capability,"ASSERT_CLEANUP"));
});
test.each(OWNER_PLATFORMS)("%s: drain asks the base endpoint and waits on the derived wait endpoint",async(platform)=>{
  const f=await owner(platform);const native=await create(f);
  await native.drain!(AbortSignal.timeout(1000));
  expect(f.calls.map(call=>call.frame)).toEqual(["OWNER1\t0\t0\t3000\tCURRENT","OWNER1\t1\t2\t30000\tBROWSER_DRAIN"]);
  f.calls.length=0;f.slowDrain=true;await native.drain!(AbortSignal.timeout(1000));
  const unix=platform!==BrowserOwnerPlatform.Windows;const stem=f.endpoint.replace(/-browser(\.sock)?$/,"");
  expect(f.calls.map(call=>call.args[1])).toEqual(unix?[`${stem}.sock`,`${stem}.sock`,`${stem}-browser-wait.sock`]:[stem,stem,`${stem}-browser-wait`]);
  expect(f.calls.at(-1)?.frame).toBe(`WAIT ${DRAIN_ID}`);
});
test.each(["refuse","oversized","silent"] as const)("a helper that %s yields false for assert",async(mode)=>{
  const f=await owner(BrowserOwnerPlatform.Linux);const native=await create(f);f.mode=mode;
  if(mode==="silent"){const controller=new AbortController();const pending=native.drain!(controller.signal);await Promise.resolve();controller.abort();await expect(pending).rejects.toThrow("browser_cleanup_unconfirmed");return;}
  expect(await native(input)).toBe(false);
});
test("a drain without a matching lease is not confirmed",async()=>{
  const f=await owner(BrowserOwnerPlatform.Macos);const native=await create(f);f.mode="refuse";
  await expect(native.drain!(AbortSignal.timeout(1000))).rejects.toThrow("browser_cleanup_unconfirmed");
});

const mismatch:[BrowserOwnerPlatform,string][]=[[BrowserOwnerPlatform.Windows,"darwin"],[BrowserOwnerPlatform.Windows,"linux"],[BrowserOwnerPlatform.Macos,"win32"],[BrowserOwnerPlatform.Linux,"win32"]];
test.each(mismatch)("%s owner JSON is rejected on node platform %s",async(platform,nodePlatform)=>{
  const f=await owner(platform);
  await expect(create(f,f.encoded(),nodePlatform)).rejects.toThrow("browser_native_owner_unavailable");
});
test.each(["freebsd","aix","sunos"])("unsupported platform %s is rejected for every transport",async(nodePlatform)=>{
  for(const platform of OWNER_PLATFORMS){const f=await owner(platform);await expect(create(f,f.encoded(),nodePlatform)).rejects.toThrow("browser_native_owner_unavailable");}
});
test.each(OWNER_PLATFORMS)("%s: a wrong program digest is rejected",async(platform)=>{
  const f=await owner(platform);
  await expect(create(f,f.encoded({program_digest:"0".repeat(64)}))).rejects.toThrow("browser_native_owner_unavailable");
});
test("a named-pipe owner without a transport key keeps working on Windows",async()=>{
  const f=await owner(BrowserOwnerPlatform.Windows);
  const native=await create(f,f.encoded({transport:undefined}));
  expect(await native(input)).toBe(true);
});
test("a unix owner cannot carry pipe fields and a pipe owner cannot carry socket fields",async()=>{
  const unix=await owner(BrowserOwnerPlatform.Linux);const pipe=await owner(BrowserOwnerPlatform.Windows);
  await expect(create(unix,unix.encoded({pipe_name:"x-browser"}))).rejects.toThrow();
  await expect(create(pipe,pipe.encoded({socket_path:"/tmp/x-browser.sock"}))).rejects.toThrow();
  await expect(create(unix,unix.encoded({transport:"tcp"}))).rejects.toThrow();
});
const badSockets:[string,string][]=[["relative","tmp/x-browser.sock"],["no suffix","/tmp/x.sock"],["dot dot","/tmp/../x-browser.sock"],["NUL byte","/tmp/x\0y-browser.sock"],["over 100 bytes",`/tmp/${"a".repeat(100)}-browser.sock`],["empty","" ],["windows drive path","C:\\x-browser.sock"]];
test.each(badSockets)("unix socket path is rejected: %s",async(_name,path)=>{
  const f=await owner(BrowserOwnerPlatform.Macos);
  await expect(create(f,f.encoded({socket_path:path}))).rejects.toThrow();
});
test("unix socket path whose derived wait socket exceeds sun_path is rejected, a shorter one is accepted",async()=>{
  const f=await owner(BrowserOwnerPlatform.Macos);const stem=(n:number)=>`/${"a".repeat(n-"-browser.sock".length-1)}-browser.sock`;
  await expect(create(f,f.encoded({socket_path:stem(100)}))).rejects.toThrow();
  expect(await create(f,f.encoded({socket_path:stem(99)}))).toBeFunction();
});

test("platform mapping and the transport/platform constants are the protocol's",()=>{
  expect([["win32","windows"],["darwin","macos"],["linux","linux"],["freebsd",null]].map(([node])=>browserOwnerPlatform(node!))).toEqual(["windows","macos","linux",null]);
  expect(Object.values(BrowserOwnerTransport)).toEqual(["named_pipe","unix_socket"]);
});
test.each(OWNER_PLATFORMS)("%s in-page capabilities: screenshot, dialogs and downloads, no trusted input until a native backend exists",(platform)=>{
  const caps=ENGINE_CAPABILITIES_BY_PLATFORM[platform];
  expect(caps).toEqual({[EngineCapability.TrustedInput]:false,[EngineCapability.AxTree]:false,[EngineCapability.CrossOriginFrames]:false,[EngineCapability.NetworkObserve]:false,[EngineCapability.Dialogs]:true,[EngineCapability.Downloads]:true,[EngineCapability.FileUpload]:false,[EngineCapability.Screenshot]:true});
});
