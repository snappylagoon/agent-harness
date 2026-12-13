import { expect,test } from "bun:test";
import { occludeBrowsers,registerBrowserSurface } from "@/features/browser/Surface";
import type { BrowserAdapter,BrowserCommand } from "@/features/browser/Contract";
test("nested overlays wait for native acknowledgement and hide surfaces created during their lifetime",async()=>{
 const commands:BrowserCommand[]=[];let acknowledge:()=>void=()=>undefined;let hold=false;
 const adapter:BrowserAdapter={subscribe:()=>()=>undefined,command(command){commands.push(command);return hold&&command.kind==="geometry"?new Promise<void>(resolve=>{acknowledge=resolve;}):Promise.resolve();}};
 const identity={scopeKey:"scope",paneId:"one",instanceId:"one"};const surface=registerBrowserSurface(adapter,identity);
 const bounds={x:0,y:80,width:400,height:300,scale:1.25,visible:true};surface.measure(bounds);hold=true;
 const first=occludeBrowsers();let ready=false;void first.ready.then(()=>{ready=true;});await Promise.resolve();expect(ready).toBe(false);acknowledge();await first.ready;hold=false;
 const second=occludeBrowsers();await second.ready;
 const later=registerBrowserSurface(adapter,{...identity,paneId:"two",instanceId:"two"});later.measure(bounds);
 expect(commands.filter(command=>command.kind==="geometry").slice(-1)[0]).toMatchObject({geometry:{visible:false}});
 first();expect(commands.filter(command=>command.kind==="geometry").slice(-1)[0]).toMatchObject({geometry:{visible:false}});
 second();expect(commands.filter(command=>command.kind==="geometry").slice(-1)[0]).toMatchObject({geometry:{visible:true}});
 surface.close();later.close();
});
test("failed native hide permits an overlay only after exact-instance close acknowledgement",async()=>{
 let fail=false;let close:()=>void=()=>undefined;let reported=false;
 const adapter:BrowserAdapter={subscribe:()=>()=>undefined,command(command){if(command.kind==="geometry"&&fail)return Promise.reject(Error("controller stopped"));if(command.kind==="close")return new Promise<void>(resolve=>{close=resolve;});return Promise.resolve();}};
 const surface=registerBrowserSurface(adapter,{scopeKey:"scope",paneId:"failure",instanceId:"failure"},()=>{reported=true;});
 surface.measure({x:0,y:0,width:400,height:300,scale:1,visible:true});fail=true;const lease=occludeBrowsers();let ready=false;void lease.ready.then(()=>{ready=true;});await Promise.resolve();await Promise.resolve();expect(reported).toBe(true);expect(ready).toBe(false);close();await lease.ready;expect(ready).toBe(true);lease();surface.close();close();
});
