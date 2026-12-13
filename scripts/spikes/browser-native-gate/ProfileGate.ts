import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,readFileSync,copyFileSync,existsSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {join,resolve} from "node:path";
const root=resolve(import.meta.dir,"../../..");const run=mkdtempSync(join(root,".tmp/browser-gate-run-product-profile-"));
writeFileSync(join(run,"profile-fixture-owned.json"),"task_0e29ab6f6131");
const start=Date.now();const step=(message:string)=>console.log(`[${((Date.now()-start)/1000).toFixed(1)}s] G3 ${message}`);
const observations:any[]=[];let phase="write";
const marker="owned_synthetic_a";
const site=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(request){
 const url=new URL(request.url);
 if(url.pathname==="/private-site")return new Response(request.headers.get("cookie")?.split(";").some(item=>item.trim()===`site_login=${marker}`)?"owned synthetic private site":"signed out",{status:request.headers.get("cookie")?.includes(`site_login=${marker}`)?200:401});
 if(url.pathname==="/observe"){observations.push({phase,cookieHeader:request.headers.get("cookie"),...await request.json() as any});return new Response("recorded");}
 const write=url.pathname==="/write";const tag=url.searchParams.get("tag");
 const script=`(async()=>{const write=${JSON.stringify(write)};const tag=${JSON.stringify(tag)};const marker=${JSON.stringify(marker)};
 if(write){localStorage.setItem('owned_browser_login',marker);document.cookie='site_public=owned_synthetic_a; Max-Age=3600; Path=/; SameSite=Lax';}
 const db=await new Promise((resolve,reject)=>{const request=indexedDB.open('owned_browser_site',1);request.onupgradeneeded=()=>request.result.createObjectStore('kv');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
 if(write)await new Promise((resolve,reject)=>{const transaction=db.transaction('kv','readwrite');transaction.objectStore('kv').put(marker,'login');transaction.oncomplete=resolve;transaction.onerror=()=>reject(transaction.error);});
 const stored=await new Promise((resolve,reject)=>{const request=db.transaction('kv').objectStore('kv').get('login');request.onsuccess=()=>resolve(request.result??null);request.onerror=()=>reject(request.error);});db.close();
 const privateResponse=await fetch('/private-site');const data={tag,bridge:typeof __TAURI_INTERNALS__!=='undefined',ipc:typeof globalThis.ipc!=='undefined',shellMarker:localStorage.getItem('synthetic-shell-only-marker'),local:localStorage.getItem('owned_browser_login'),indexed:stored,cookies:document.cookie,privateStatus:privateResponse.status};
 await fetch('/observe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});document.title='g3_ready:'+tag;document.body.append(' '+JSON.stringify(data));
 })().catch(error=>{document.title='g3_error:'+String(error);});`;
 return new Response(`<!doctype html><title>Owned profile page</title><h1>Owned synthetic site</h1><script>${script}</script>`,{headers:{"Content-Type":"text/html",...(write?{"Set-Cookie":`site_login=${marker}; Max-Age=3600; HttpOnly; SameSite=Lax; Path=/`}:{})}});
}});
let active:ReturnType<typeof Bun.spawn>|null=null;
const stop=()=>{if(active&&active.exitCode===null){console.error("STALE: G3 owned native phase; stopping its process tree");execFileSync("taskkill",["/PID",String(active.pid),"/T","/F"],{timeout:10000,stdio:"pipe"});}};
async function launch(profilePhase:"write"|"read"){
 phase=profilePhase;const manifest=join(run,`manifest-${phase}.json`);writeFileSync(manifest,JSON.stringify({pageOrigin:site.url.origin,apiOrigin:"http://127.0.0.1:9",profilePhase}));
 step(`launching ${phase} with app-owned UDF; no harness credentials`);
 active=Bun.spawn(["python",join(import.meta.dir,"Run.py"),"--mode","product-profile","--manifest",manifest,"--owned-root",run,"--no-build",...(phase==="write"?["--retain-profile"]:[])],{cwd:root,stdout:"inherit",stderr:"inherit",stdin:"ignore"});
 const deadline=setTimeout(stop,75000);let code:number;try{code=await active.exited;}finally{clearTimeout(deadline);}assert.equal(code,0);
 const evidence=JSON.parse(readFileSync(join(run,`g3-${phase}-evidence.json`),"utf8"));assert.equal(evidence.error,undefined);assert.equal(evidence.shellMarker,"shell-value");
 const nativeHostPid=Number(readFileSync(join(run,"native-host.pid"),"utf8"));copyFileSync(join(run,"native.log"),join(run,`native-${phase}.log`));
 if(existsSync(join(run,"native-window.png")))copyFileSync(join(run,"native-window.png"),join(run,`native-${phase}.png`));
 return {...evidence,nativeHostPid};
}
try{
 const write=await launch("write");assert.equal(observations.length,3);step("same-scope and other-scope native reports collected before owned host restart");
 const read=await launch("read");assert.equal(observations.length,5);assert.notEqual(write.nativeHostPid,read.nativeHostPid);
 for(const row of observations){const expected=["write_a","same_scope","restart_a"].includes(row.tag);assert.equal(row.bridge,false);assert.equal(row.ipc,false);assert.equal(row.shellMarker,null);assert.equal(row.local,expected?marker:null);assert.equal(row.indexed,expected?marker:null);assert.equal(row.privateStatus,expected?200:401);assert.equal(Boolean(row.cookieHeader?.includes(`site_login=${marker}`)),expected);assert.equal(row.cookies.includes("site_login="),false);}
 const a=write.rows.filter((row:any)=>row.scopeKey==="profile_a"),b=write.rows.find((row:any)=>row.scopeKey==="profile_b");assert.equal(a.length,2);assert.equal(a[0].browserProcessId,a[1].browserProcessId);assert.notEqual(a[0].browserProcessId,b.browserProcessId);
 const aRestart=read.rows.find((row:any)=>row.scopeKey==="profile_a");assert.notEqual(a[0].browserProcessId,aRestart.browserProcessId,"actual browser process restarted, not only a DOM view");
 writeFileSync(join(run,"g3-evidence.json"),JSON.stringify({observations,write,read,conclusion:"Same-scope HTTP-only synthetic login/cookies/localStorage/IndexedDB persisted across owned native host and browser-process restart; another scope and shell storage isolated"},null,2));
 step(`PASS: native cookies/login and storage persisted across distinct host/browser PIDs; report ${join(run,"g3-evidence.json")}`);
}finally{
 stop();await site.stop(true);
 // The read phase normally removes UDFs; this bounded helper also handles an interrupted write phase.
 execFileSync("python",[join(import.meta.dir,"CleanupProfile.py"),run],{cwd:root,timeout:15000,stdio:"inherit"});
}
