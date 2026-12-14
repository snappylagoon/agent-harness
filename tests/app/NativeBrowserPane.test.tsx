import {afterEach,expect,test} from "bun:test";
import {act} from "react";
import type {BrowserAdapter,BrowserCommand,BrowserFact} from "@/features/browser/Contract";
const {render,waitFor,cleanup,releaseDom,fireEvent}=await import("./Dom");
const {NativeBrowserPane}=await import("@/features/browser/NativeBrowserPane");
const {BrowserRuntimeProvider}=await import("@/features/browser/BrowserRuntime");
const {BrowserSurface}=await import("@/features/browser/BrowserSurface");
const {ClientProvider}=await import("@/client/ClientProvider");
const {setNative}=await import("@/native/Native");
const {createEndpointRef}=await import("@agent-harness/client-sdk");
const {createSwapChannel}=await import("@/connection/Swap");
const {occludeBrowsers}=await import("@/features/browser/Surface");
const {browserClip}=await import("@/features/browser/Geometry");
releaseDom();afterEach(cleanup);
function fixture(){const commands:BrowserCommand[]=[],listeners=new Set<(fact:BrowserFact)=>void>();const adapter:BrowserAdapter={async command(command){commands.push(command);},subscribe(listener){listeners.add(listener);return()=>{listeners.delete(listener);};}};return{commands,adapter,emit(fact:BrowserFact){for(const listener of listeners)listener(fact);}};}
const callbacks={onNavigate:(_url:string)=>undefined,onTitle:(_title:string)=>undefined,onNewTab:(_url:string)=>undefined,onFocus:()=>undefined,onClose:()=>undefined};
test("automation allocation preserves native issued instance and never automatically takes manual focus",async()=>{
 const f=fixture(),takeovers:string[]=[];
 f.adapter.automation={prepare:async()=>{throw Error("No claim expected");},perform:async()=>{throw Error("No action expected");},cancel:async()=>undefined,revokeGrant:async()=>undefined,reset:async()=>undefined,takeover:async id=>{takeovers.push(id);}};
 const view=render(<NativeBrowserPane {...callbacks} adapter={f.adapter} scopeKey="automation-owned" paneId="owned-pane" apiOrigin="http://127.0.0.1:10001" visible focused url="https://example.com/" automation={{instanceId:"native-instance",scopeKey:"automation-owned",actionId:"native-action"}}/>);
 await waitFor(()=>expect(f.commands.some(c=>c.kind==="create")).toBe(true));const created=f.commands.find(c=>c.kind==="create")!;
 expect(created).toMatchObject({instanceId:"native-instance",automationActionId:"native-action"});
 await act(async()=>f.emit({...created,kind:"snapshot",seq:1,snapshot:{url:"https://example.com/",title:"Owned",canBack:false,canForward:false,phase:"ready",navigationId:1,error:null}}));
 expect(f.commands.filter(c=>c.kind==="focus")).toHaveLength(0);
 expect(takeovers).toEqual([]);
 fireEvent.pointerDown(view.getByRole("textbox",{name:"Address"}));
 expect(takeovers).toEqual(["native-instance"]);
 view.unmount();expect(f.commands.some(c=>c.kind==="close"&&c.instanceId==="native-instance")).toBe(true);
});
test.each([{radius:"14px",expected:[13,13]},{radius:"50%",expected:[99,49]},{radius:"200px",expected:[49,49]}])("native clip uses the inner border curve for $radius",async({radius,expected})=>{
 const view=render(<div className="main-surface" style={{border:"1px solid black",borderRadius:radius}}><div data-content/></div>);
 const owner=view.container.firstElementChild as HTMLElement;owner.getBoundingClientRect=()=>({x:10,y:20,width:200,height:100} as DOMRect);
 expect(browserClip(owner.firstElementChild as HTMLElement)).toEqual({x:11,y:21,width:198,height:98,radii:[expected,expected,expected,expected]});
 await act(async()=>{await Promise.resolve();});
});
test("pointer on the hidden native placeholder cannot directly focus its hidden controller",async()=>{
 const f=fixture(),lease=occludeBrowsers();
 try{
  const view=render(<NativeBrowserPane {...callbacks} adapter={f.adapter} scopeKey="owned" paneId="pointer" apiOrigin="http://127.0.0.1:10001" visible/>);
  await waitFor(()=>expect(f.commands.some(command=>command.kind==="create")).toBe(true));
  fireEvent.pointerDown(view.container.querySelector("[data-native-browser-content]")!);
  await act(async()=>{await Promise.resolve();});expect(f.commands.filter(command=>command.kind==="focus")).toHaveLength(0);
 }finally{lease();}
});
test("native URL facts do not echo navigation, while a changed trusted pane URL becomes one native intent",async()=>{
 const f=fixture(),props={...callbacks,adapter:f.adapter,scopeKey:"owned",paneId:"one",apiOrigin:"http://127.0.0.1:10001",visible:true};
 const view=render(<NativeBrowserPane {...props} url="https://example.com/"/>);
 await waitFor(()=>expect(f.commands.some(command=>command.kind==="create")).toBe(true));const identity=f.commands.find(command=>command.kind==="create")!;
 await act(async()=>f.emit({...identity,kind:"snapshot",seq:1,snapshot:{url:"https://example.com/page",title:"Page",canBack:true,canForward:false,phase:"ready",navigationId:1,error:null}}));
 view.rerender(<NativeBrowserPane {...props} url="https://example.com/page"/>);
 view.rerender(<NativeBrowserPane {...props} url="https://example.com/from-plugin"/>);
 await waitFor(()=>expect(f.commands.filter(command=>command.kind==="navigate")).toEqual([{scopeKey:identity.scopeKey,paneId:identity.paneId,instanceId:identity.instanceId,kind:"navigate",url:"https://example.com/from-plugin"}]));
});
test("workspace endpoint handover retires old native instances without delivering shell tokens",async()=>{
 const f=fixture(),ref=createEndpointRef({baseUrl:"http://127.0.0.1:10001/path",token:"synthetic-shell-only-token"}),swap=createSwapChannel(ref);
 const restore=setNative({browser:f.adapter,notify:async()=>undefined,openExternal:async()=>undefined,openPath:async()=>false,pickFiles:async()=>[]});
 try{
  const view=render(<ClientProvider value={{client:{} as any,swap,mode:"tauri",label:"owned"}}><BrowserRuntimeProvider><BrowserSurface {...callbacks} scopeKey="owned" paneId="one" visible layoutRevision={0} url="https://example.com/"/></BrowserRuntimeProvider></ClientProvider>);
  await waitFor(()=>expect(f.commands.filter(command=>command.kind==="create").length).toBe(1));const first=f.commands.find(command=>command.kind==="create")!;
  await act(async()=>swap.markPending());await waitFor(()=>expect(f.commands.some(command=>command.kind==="close"&&command.instanceId===first.instanceId)).toBe(true));
  await act(async()=>swap.provide({baseUrl:"http://127.0.0.1:10002/other",token:"another-synthetic-token"}));
  await waitFor(()=>expect(f.commands.filter(command=>command.kind==="create").length).toBe(2));
  const created=f.commands.filter(command=>command.kind==="create");expect(created[1]).toMatchObject({scopeKey:"owned",paneId:"one",apiOrigin:"http://127.0.0.1:10002"});expect(created[1]!.instanceId).not.toBe(first.instanceId);
  expect(JSON.stringify(f.commands)).not.toContain("synthetic-token");expect(JSON.stringify(f.commands)).not.toContain("shell-only-token");view.unmount();
 }finally{restore();}
});
test("scope replacement queues native close before the replacement create",async()=>{
 const f=fixture(),props={...callbacks,adapter:f.adapter,paneId:"one",apiOrigin:"http://127.0.0.1:10001",visible:true,url:"https://example.com/"};
 const view=render(<NativeBrowserPane {...props} scopeKey="first"/>);await waitFor(()=>expect(f.commands.filter(command=>command.kind==="create").length).toBe(1));
 view.rerender(<NativeBrowserPane {...props} scopeKey="second"/>);await waitFor(()=>expect(f.commands.filter(command=>command.kind==="create").length).toBe(2));
 const oldClose=f.commands.findIndex(command=>command.kind==="close"&&command.scopeKey==="first"),newCreate=f.commands.findIndex(command=>command.kind==="create"&&command.scopeKey==="second");expect(oldClose).toBeGreaterThan(-1);expect(oldClose).toBeLessThan(newCreate);
});

test("late focus from a hidden cached native tab cannot select it again",async()=>{
 const f=fixture();let focused=0;const props={...callbacks,adapter:f.adapter,scopeKey:"owned",paneId:"one",apiOrigin:"http://127.0.0.1:10001",url:"https://example.com/",onFocus:()=>{focused++;}};
 const view=render(<NativeBrowserPane {...props} visible/>);await waitFor(()=>expect(f.commands.some(command=>command.kind==="create")).toBe(true));const identity=f.commands.find(command=>command.kind==="create")!;
 view.rerender(<NativeBrowserPane {...props} visible={false}/>);await act(async()=>f.emit({...identity,kind:"focused",seq:1}));expect(focused).toBe(0);
 view.rerender(<NativeBrowserPane {...props} visible/>);await act(async()=>f.emit({...identity,kind:"focused",seq:2}));expect(focused).toBe(1);
});


test("address draft survives toolbar focus until its explicit external action",async()=>{
 const f=fixture(),opened:string[]=[];const restore=setNative({browser:f.adapter,notify:async()=>undefined,openExternal:async url=>{opened.push(url);},openPath:async()=>false,pickFiles:async()=>[]});
 try{
  const view=render(<NativeBrowserPane {...callbacks} adapter={f.adapter} scopeKey="owned" paneId="one" apiOrigin="http://127.0.0.1:10001" visible url="https://example.com/"/>);
  const address=view.getByRole("textbox",{name:"Address"});fireEvent.change(address,{target:{value:"brave.com/new"}});fireEvent.blur(address);fireEvent.click(view.getByRole("button",{name:"Open externally"}));
  await waitFor(()=>expect(opened).toEqual(["https://brave.com/new"]));
 }finally{restore();}
});
