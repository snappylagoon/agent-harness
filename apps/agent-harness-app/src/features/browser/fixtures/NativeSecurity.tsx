import { createRoot } from "react-dom/client";
import { useEffect,useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { nativeBrowser } from "@/native/Browser";
import { NativeBrowserPane } from "@/features/browser/NativeBrowserPane";
import type { BrowserAdapter,BrowserFact,BrowserIdentity } from "@/features/browser/Contract";
import "./NativeDock.css";
const config=(window as any).__BROWSER_FIXTURE__ as {pageOrigin:string;apiOrigin:string;tlsOrigin:string};
const base=nativeBrowser(),facts:BrowserFact[]=[],identities=new Map<string,BrowserIdentity>();base.subscribe(fact=>facts.push(fact));
const adapter:BrowserAdapter={...base,command(command){if(command.kind==="create")identities.set(command.paneId,command);return base.command(command);}};
const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
function Fixture(){const[status,setStatus]=useState("Preparing owned failure proof");const[visible,setVisible]=useState(true);
 useEffect(()=>{const evidence:any[]=JSON.parse(sessionStorage.getItem("owned-g5-steps")??"[]");
 const until=async(step:string,predicate:()=>boolean,limit=12000)=>{const end=performance.now()+limit;let progress=performance.now()+10000;while(performance.now()<end){if(predicate()){evidence.push({step,facts:facts.slice(-5)});setStatus(step);await invoke("fixture_log",{message:"G5 "+step});return;}if(performance.now()>progress){await invoke("fixture_log",{message:"G5 waiting for "+step});progress=performance.now()+10000;}await delay(60);}throw Error("Deadline: "+step);};
 const latest=()=>facts.findLast(fact=>fact.kind==="snapshot");
 const ready=()=>{const fact=latest();return fact?.kind==="snapshot"&&fact.instanceId===identities.get("main")?.instanceId&&fact.snapshot.phase==="ready"&&fact.snapshot.url===config.pageOrigin+"/security";};
 const send=(action:Record<string,unknown>)=>adapter.command({...identities.get("main")!,...action} as any);
 const clickContent=async(y:number)=>{
  const end=performance.now()+5000;let visible=false;
  while(performance.now()<end){const rows=await invoke<any[]>("fixture_observe");visible=rows.some(row=>row.instanceId===identities.get("main")!.instanceId&&row.visible);if(visible)break;await delay(60);}
  if(!visible)throw Error("Native content did not restore after overlay");
  await send({kind:"focus"});await invoke("fixture_click",{instanceId:identities.get("main")!.instanceId,x:70,y});
 };
 const prompt=()=>facts.findLast(fact=>fact.kind==="prompt");
 const lastPrompt=()=>{const fact=prompt();if(fact?.kind!=="prompt")throw Error("Missing native prompt");return {...fact.prompt,instanceId:fact.instanceId};};
 const actualPrompt=()=>[...document.querySelectorAll<HTMLButtonElement>("button")].some(button=>button.textContent?.trim()==="Allow once"&&button.checkVisibility());
 void(async()=>{
  await until("native owned site ready",ready);
  const old= sessionStorage.getItem("owned-g5-reload-old");
  if(old){
   const rows=await invoke<any[]>("fixture_observe");if(rows.length!==1||rows[0].instanceId===old)throw Error("Shell reload retained stale native controller");
   evidence.push({step:"shell reload reconciles to one fresh native generation",rows});
   sessionStorage.removeItem("owned-g5-reload-old");sessionStorage.removeItem("owned-g5-steps");
   await invoke("fixture_finish",{evidence:{profilePhase:"security",steps:evidence,facts,rows}});return;
  }
  await send({kind:"navigate",url:config.tlsOrigin+"/private-tls"});
  await until("untrusted TLS certificate fails closed",()=>facts.some(fact=>fact.kind==="notice"&&fact.message.startsWith("TLS certificate verification failed"))&&latest()?.kind==="snapshot"&&(latest() as any).snapshot.phase==="error");
  await send({kind:"navigate",url:config.pageOrigin+"/security"});await until("recovery from TLS error uses ordinary navigation",ready);
  await clickContent(70);await until("native unsupported protocol blocked without OS launch",()=>facts.some(fact=>fact.kind==="notice"&&fact.message==="A protected or unsupported address was blocked"));
  await clickContent(20);await until("native permission deferred before navigation",actualPrompt);const cancelled=lastPrompt();
  await send({kind:"navigate",url:config.pageOrigin+"/security?new-document"});await until("navigation cancels the exact native permission request",()=>facts.some(fact=>fact.kind==="request_closed"&&fact.instanceId===cancelled.instanceId&&fact.requestId===cancelled.requestId));
  let stale=false;try{await send({kind:"resolve_permission",requestId:cancelled.requestId,allow:true});}catch{stale=true;}if(!stale)throw Error("Stale permission allowed");
  await send({kind:"navigate",url:config.pageOrigin+"/security"});await until("ready after request cancellation",ready);
  await clickContent(20);await until("permission before hidden-pane transition",actualPrompt);const hiddenPrompt=lastPrompt();setVisible(false);
  await until("hidden pane denies its pending permission",()=>facts.some(fact=>fact.kind==="request_closed"&&fact.instanceId===hiddenPrompt.instanceId&&fact.requestId===hiddenPrompt.requestId));setVisible(true);
  await until("hidden-pane dialog completes",()=>!document.querySelector("[data-slot=dialog-content]"));
  await clickContent(20);await until("permission before renderer crash",actualPrompt);const crashedPrompt=lastPrompt();const crashed=identities.get("main")!.instanceId;
  await invoke("fixture_crash",{instanceId:crashed});
  await until("actual renderer failure closes native request and exposes retry",()=>facts.some(fact=>fact.kind==="failed")&&facts.some(fact=>fact.kind==="request_closed"&&fact.instanceId===crashedPrompt.instanceId&&fact.requestId===crashedPrompt.requestId)&&document.querySelector("[data-native-browser-phase=failed]")!==null);
  const closed=await invoke<any[]>("fixture_observe");if(closed.length!==0)throw Error("Crashed native controller remains allocated");
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(button=>button.textContent?.trim()==="Retry browser")!.click();
  await until("retry creates a fresh native generation",()=>identities.get("main")?.instanceId!==crashed&&ready());
  await clickContent(20);await until("permission held for actual sixty-second expiry",actualPrompt);const expiring=lastPrompt(),start=performance.now();
  await until("actual native sixty-second expiry denies permission",()=>facts.some(fact=>fact.kind==="request_closed"&&fact.instanceId===expiring.instanceId&&fact.requestId===expiring.requestId),65000);
  const elapsed=performance.now()-start;if(elapsed<59000)throw Error("Permission expired before the real deadline");evidence.push({step:"native request expiry measured",elapsed});
  let expired=false;try{await send({kind:"resolve_permission",requestId:expiring.requestId,allow:true});}catch{expired=true;}if(!expired)throw Error("Expired permission allowed");
  await until("expiry closes trusted dialog",()=>!document.querySelector("[data-slot=dialog-content]"));
  sessionStorage.setItem("owned-g5-reload-old",identities.get("main")!.instanceId);sessionStorage.setItem("owned-g5-steps",JSON.stringify(evidence));location.reload();
 })().catch(async error=>{setStatus(String(error));await invoke("fixture_finish",{evidence:{profilePhase:"security",error:String(error),steps:evidence,facts}});});
 },[]);
 return <><header style={{height:60,padding:8}}>Owned native failure fixture: {status}</header><div style={{height:"calc(100vh - 60px)"}}><NativeBrowserPane adapter={adapter} scopeKey="security" paneId="main" apiOrigin={config.apiOrigin} url={config.pageOrigin+"/security"} visible={visible} onNavigate={()=>undefined} onTitle={()=>undefined} onNewTab={()=>undefined}/></div></>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);
