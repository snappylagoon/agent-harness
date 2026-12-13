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
test("fixed overlay rectangles hide only intersecting surfaces and cover later moves",async()=>{
 const commands:BrowserCommand[]=[];const adapter:BrowserAdapter={subscribe:()=>()=>undefined,async command(command){commands.push(command);}};
 const left=registerBrowserSurface(adapter,{scopeKey:"scope",paneId:"left",instanceId:"left"}),right=registerBrowserSurface(adapter,{scopeKey:"scope",paneId:"right",instanceId:"right"});
 left.measure({x:0,y:40,width:400,height:300,scale:1,visible:true});right.measure({x:400,y:40,width:400,height:300,scale:1,visible:true});
 const lease=occludeBrowsers({x:10,y:50,width:100,height:40});await lease.ready;
 const shown=(id:string)=>commands.filter(command=>command.instanceId===id&&command.kind==="geometry").at(-1);
 expect(shown("left")).toMatchObject({geometry:{visible:false}});expect(shown("right")).toMatchObject({geometry:{visible:true}});
 await lease.update({x:450,y:50,width:100,height:40});expect(shown("left")).toMatchObject({geometry:{visible:true}});expect(shown("right")).toMatchObject({geometry:{visible:false}});
 left.measure({x:450,y:40,width:300,height:300,scale:1,visible:true});expect(shown("left")).toMatchObject({geometry:{visible:false}});
 lease();expect(shown("left")).toMatchObject({geometry:{visible:true}});left.close();right.close();
});
test("concurrent overlays share a failed surface close acknowledgement",async()=>{
 let fail=false,closed=0,confirm:()=>void=()=>undefined;
 const adapter:BrowserAdapter={subscribe:()=>()=>undefined,command(command){if(command.kind==="geometry"&&fail)return Promise.reject(Error("hide failed"));if(command.kind==="close"){closed++;return new Promise<void>(resolve=>{confirm=resolve;});}return Promise.resolve();}};
 const surface=registerBrowserSurface(adapter,{scopeKey:"scope",paneId:"overlap-failure",instanceId:"overlap-failure"});surface.measure({x:0,y:0,width:400,height:300,scale:1,visible:true});fail=true;
 const first=occludeBrowsers({x:0,y:0,width:50,height:50}),second=occludeBrowsers();let ready=0;void first.ready.then(()=>ready++);void second.ready.then(()=>ready++);
 await Promise.resolve();await Promise.resolve();await Promise.resolve();const late=occludeBrowsers();void late.ready.then(()=>ready++);await Promise.resolve();
 expect(ready).toBe(0);expect(closed).toBe(1);confirm();await Promise.all([first.ready,second.ready,late.ready]);expect(ready).toBe(3);first();second();late();surface.close();
});
test.each([false,true])("content focus waits for overlay release; chrome cancellation=%s",async cancelled=>{
 const commands:BrowserCommand[]=[];const adapter:BrowserAdapter={subscribe:()=>()=>undefined,async command(command){commands.push(command);}};
 const surface=registerBrowserSurface(adapter,{scopeKey:"scope",paneId:"focus",instanceId:"focus"});surface.measure({x:0,y:0,width:400,height:300,scale:1,visible:true});
 const lease=occludeBrowsers();await lease.ready;surface.deferFocus();if(cancelled)surface.cancelFocus();
 expect(commands.some(command=>command.kind==="focus")).toBe(false);lease();await new Promise(resolve=>setTimeout(resolve,0));expect(commands.filter(command=>command.kind==="focus").length).toBe(cancelled?0:1);surface.close();
});
test("stale geometry acknowledgements cannot focus a newer allocation",async()=>{
 const commands:BrowserCommand[]=[],acknowledgements:(()=>void)[]=[];
 const adapter:BrowserAdapter={subscribe:()=>()=>undefined,command(command){commands.push(command);return command.kind==="geometry"?new Promise<void>(resolve=>acknowledgements.push(resolve)):Promise.resolve();}};
 const surface=registerBrowserSurface(adapter,{scopeKey:"scope",paneId:"stale-focus",instanceId:"stale-focus"});
 surface.measure({x:0,y:0,width:400,height:300,scale:1,visible:true});surface.focus();
 acknowledgements[0]!();await new Promise(resolve=>setTimeout(resolve,0));expect(commands.some(command=>command.kind==="focus")).toBe(false);
 acknowledgements[1]!();await new Promise(resolve=>setTimeout(resolve,0));expect(commands.filter(command=>command.kind==="focus")).toHaveLength(1);surface.close();
});
test("a real focus failure from the current visible allocation remains reportable",async()=>{
 const errors:unknown[]=[];const adapter:BrowserAdapter={subscribe:()=>()=>undefined,async command(command){if(command.kind==="focus")throw Error("controller disconnected");}};
 const surface=registerBrowserSurface(adapter,{scopeKey:"scope",paneId:"focus-error",instanceId:"focus-error"},()=>undefined,error=>errors.push(error));
 surface.measure({x:0,y:0,width:400,height:300,scale:1,visible:true});surface.focus();await new Promise(resolve=>setTimeout(resolve,0));expect(String(errors[0])).toContain("controller disconnected");surface.close();
});
