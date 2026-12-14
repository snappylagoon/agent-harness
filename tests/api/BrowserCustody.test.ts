import { expect,test } from "bun:test";
import { privateBrowserLifecycle } from "@agent-harness/api";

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
