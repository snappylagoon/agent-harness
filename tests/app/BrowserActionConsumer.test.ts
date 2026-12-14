import {expect,test} from "bun:test";
import {EventType} from "@agent-harness/event-bus";
import type {AgentClient} from "@agent-harness/client-sdk";
import {connectBrowserActions} from "@agent-harness/app/features/browser/Automation";
import type {BrowserPreparation,BrowserAutomationPort} from "@agent-harness/app/features/browser/Automation";
import {until} from "./CountingClient";

test("browser action facts pass only an ID to private claims and terminal success never cancels input",async()=>{
 const prepared:string[]=[],cancelled:string[]=[];let finish!:(value:BrowserPreparation)=>void;
 const port:BrowserAutomationPort={prepare:id=>{prepared.push(id);return new Promise(resolve=>{finish=resolve;});},perform:async()=>{throw Error("No native action in this unit test");},cancel:async id=>{cancelled.push(id);},revokeGrant:async()=>undefined,takeover:async()=>undefined,reset:async()=>undefined};
 const feed=connectBrowserActions({} as AgentClient,port);
 const fact=(revision:number,state:string,outcome?:string)=>feed.fact({type:EventType.BrowserActionChanged,data:{session_id:"owned",action_id:"one",revision,state,outcome,script:"never a command"}});
 try{
  fact(1,"queued");fact(1,"queued");await until(()=>prepared.length===1,"one private claim");
  fact(2,"terminal","completed");expect(cancelled).toEqual([]);
  fact(3,"terminal","uncertain");expect(cancelled).toEqual(["one"]);
  fact(1,"queued");expect(prepared).toEqual(["one"]);
 }finally{feed.stop();finish({} as BrowserPreparation);}
});

test("browser grant revocation passes its exact opaque ID and never becomes a new action",async()=>{
 const grants:string[]=[];
 const port:BrowserAutomationPort={prepare:async()=>{throw Error("No claim expected");},perform:async()=>{throw Error("No native action expected");},cancel:async()=>undefined,revokeGrant:async id=>{grants.push(id);},takeover:async()=>undefined,reset:async()=>undefined};
 const feed=connectBrowserActions({} as AgentClient,port);
 const event={type:EventType.BrowserGrantChanged,data:{grant_id:"owned-grant",revision:2,state:"revoked"}};
 try{feed.fact(event);feed.fact(event);expect(grants).toEqual(["owned-grant"]);}finally{feed.stop();}
});
