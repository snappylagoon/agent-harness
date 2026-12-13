import { createRoot } from "react-dom/client";
import { useEffect,useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { nativeBrowser } from "@/native/Browser";
import type { BrowserFact,BrowserIdentity } from "@/features/browser/Contract";
import "./NativeDock.css";
const config=(window as any).__BROWSER_FIXTURE__ as {pageOrigin:string;apiOrigin:string;profilePhase:"write"|"read"};
const adapter=nativeBrowser();const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
function Fixture(){const[status,setStatus]=useState("Owned profile proof preparing");useEffect(()=>{
 const facts:BrowserFact[]=[];const unsubscribe=adapter.subscribe(fact=>{facts.push(fact);});
 const created:BrowserIdentity[]=[];
 const create=async(scopeKey:string,paneId:string,path:string,index:number)=>{
  const identity={scopeKey,paneId,instanceId:crypto.randomUUID()};created.push(identity);
  await adapter.command({...identity,kind:"create",url:config.pageOrigin+path,apiOrigin:config.apiOrigin,geometry:{x:index*innerWidth/3,y:80,width:innerWidth/3,height:innerHeight-80,scale:devicePixelRatio,revision:1,visible:true}});
  const end=performance.now()+15000;while(performance.now()<end){const ready=facts.find(fact=>fact.instanceId===identity.instanceId&&fact.kind==="snapshot"&&fact.snapshot.title.startsWith("g3_ready:"));if(ready){setStatus(paneId+" observed");await invoke("fixture_log",{message:"G3 "+paneId+" actual site storage/cookie report observed"});return identity;}await delay(100);}throw Error("Native profile page did not finish: "+paneId);
 };
 void(async()=>{
  if(config.profilePhase==="write"){
   await create("profile_a","write_a","/write?tag=write_a",0);
   await create("profile_a","same_scope","/read?tag=same_scope",1);
   await create("profile_b","other_scope","/read?tag=other_scope",2);
  }else{
   await create("profile_a","restart_a","/read?tag=restart_a",0);
   await create("profile_b","restart_b","/read?tag=restart_b",1);
  }
  const rows=await invoke("fixture_observe");await delay(9000);
  await invoke("fixture_finish",{evidence:{profilePhase:config.profilePhase,rows,shellMarker:localStorage.getItem("synthetic-shell-only-marker"),facts: facts.filter(fact=>fact.kind==="snapshot").map(fact=>({instanceId:fact.instanceId,kind:fact.kind,title:fact.snapshot.title,url:fact.snapshot.url}))}});
 })().catch(async error=>{setStatus(String(error));await invoke("fixture_finish",{evidence:{profilePhase:config.profilePhase,error:String(error),facts:facts.slice(-20)}});});
 return()=>{unsubscribe();for(const identity of created)void adapter.command({...identity,kind:"close"});};
},[]);return <div style={{fontFamily:"sans-serif",height:80,padding:12}}>Owned synthetic profile/login fixture: {status}</div>;}
createRoot(document.getElementById("root")!).render(<Fixture/>);
