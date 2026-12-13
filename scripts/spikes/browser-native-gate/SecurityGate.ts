import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,readFileSync,unlinkSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {join,resolve} from "node:path";
const root=resolve(import.meta.dir,"../../.."),run=mkdtempSync(join(root,".tmp/browser-gate-run-product-profile-"));writeFileSync(join(run,"profile-fixture-owned.json"),"task_0e29ab6f6131");
const start=Date.now();const step=(message:string)=>console.log(`[${((Date.now()-start)/1000).toFixed(1)}s] G5 ${message}`);
const certificate=join(run,"certificate.pem"),key=join(run,"key.pem");
execFileSync("C:/Program Files/Git/usr/bin/openssl.exe",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=127.0.0.1","-addext","subjectAltName=IP:127.0.0.1","-keyout",key,"-out",certificate],{timeout:15000,stdio:"pipe"});
let tlsRequests=0;
const tls=Bun.serve({hostname:"127.0.0.1",port:0,tls:{key:Bun.file(key),cert:Bun.file(certificate)},fetch(){tlsRequests++;return new Response("This synthetic TLS page must never be reached");}});
const site=Bun.serve({hostname:"127.0.0.1",port:0,fetch(){return new Response(`<!doctype html><title>Owned security page</title><style>body{margin:0}button,a{position:absolute;left:0;width:220px;height:40px}</style><button id="permission" style="top:0">Synthetic notification permission</button><a style="top:50px" href="owned-gate-no-handler:blocked">Blocked external protocol</a><script>permission.onclick=async()=>{document.title='permission_'+await Notification.requestPermission();};</script>`,{headers:{"Content-Type":"text/html"}});}});
const manifest=join(run,"manifest-security.json");writeFileSync(manifest,JSON.stringify({pageOrigin:site.url.origin,apiOrigin:"http://127.0.0.1:9",tlsOrigin:tls.url.origin,profilePhase:"security"}));
let active:ReturnType<typeof Bun.spawn>|null=null;
const stop=()=>{if(active&&active.exitCode===null)execFileSync("taskkill",["/PID",String(active.pid),"/T","/F"],{timeout:10000,stdio:"pipe"});};
const deadline=setTimeout(()=>{console.error("STALE: owned G5 phase");stop();},110000);
try{
 step("starting real TLS failure, request cancellation/expiry, renderer crash and shell reload proof");
 active=Bun.spawn(["python",join(import.meta.dir,"Run.py"),"--mode","product-profile","--manifest",manifest,"--owned-root",run,"--no-build"],{cwd:root,stdout:"inherit",stderr:"inherit",stdin:"ignore"});
 assert.equal(await active.exited,0);const evidence=JSON.parse(readFileSync(join(run,"g5-evidence.json"),"utf8"));assert.equal(evidence.error,undefined);assert.equal(tlsRequests,0);
 writeFileSync(join(run,"security-observations.json"),JSON.stringify({tlsRequests,certificateTrustedOrImported:false,rendererCrash:"owned raw renderer only",report:"g5-evidence.json"},null,2));
 step("PASS: untrusted TLS refused before HTTP, native request cancellation/expiry, crash disposal/retry, shell reload reconciliation");
}finally{clearTimeout(deadline);stop();await site.stop(true);await tls.stop(true);unlinkSync(key);unlinkSync(certificate);execFileSync("python",[join(import.meta.dir,"CleanupProfile.py"),run],{cwd:root,timeout:15000,stdio:"inherit"});}
