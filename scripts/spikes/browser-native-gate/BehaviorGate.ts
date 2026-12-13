import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,readFileSync,existsSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {join,resolve} from "node:path";
const root=resolve(import.meta.dir,"../../.."),run=mkdtempSync(join(root,".tmp/browser-gate-run-product-profile-"));
writeFileSync(join(run,"profile-fixture-owned.json"),"task_0e29ab6f6131");
const start=Date.now();const step=(message:string)=>console.log(`[${((Date.now()-start)/1000).toFixed(1)}s] G4 ${message}`);
const download="owned synthetic download bytes\n",upload="owned synthetic upload bytes\n";writeFileSync(join(run,"upload.txt"),upload);let uploads:string[]=[];let downloadRequests=0;
const site=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(request){const path=new URL(request.url).pathname;
 if(path==="/file"){downloadRequests++;return new Response(download,{headers:{"Content-Disposition":"attachment; filename=owned.txt","Content-Type":"application/octet-stream"}});}
 if(path==="/icon.svg")return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="15" fill="green"/></svg>',{headers:{"Content-Type":"image/svg+xml"}});
 if(path==="/stream"){let timer:ReturnType<typeof setInterval>;let sent=0;return new Response(new ReadableStream({start(controller){timer=setInterval(()=>{controller.enqueue(new Uint8Array(1024));if(++sent>=100){clearInterval(timer);controller.close();}},100);},cancel(){clearInterval(timer);}}),{headers:{"Content-Disposition":"attachment; filename=stream.txt","Content-Type":"application/octet-stream","Content-Length":String(102400)}});}
 if(path==="/upload"){uploads.push(await request.text());return new Response("recorded");}
 if(path==="/slow")await Bun.sleep(2000);
 const title=path==="/child"?"Owned child tab":path==="/next"?"Owned next page":"Owned behavior page";
 return new Response(`<!doctype html><title>${title}</title><link rel="icon" href="/icon.svg"><style>body{margin:0;font:14px sans-serif}a,input,button{position:absolute;left:0;width:220px;height:40px}</style><a style="top:0" href="/child" target="_blank">Ordinary child link</a><a style="top:50px" href="/file">Synthetic download</a><input style="top:100px" type="file" id="file"><button style="top:150px" id="permission">Notification permission</button><a style="top:200px" href="/stream">Cancellable download</a><button style="top:250px" onclick="history.pushState({},'','/state#push');document.title='Owned same document'">Push state</button><button style="top:300px" onclick="location.hash='fragment'">Hash change</button><script>window.open('/script-child');document.getElementById('file').onchange=async e=>{await fetch('/upload',{method:'POST',body:await e.target.files[0].arrayBuffer()});document.title='owned_upload_complete';};document.getElementById('permission').onclick=async()=>{document.title='permission_'+await Notification.requestPermission();};</script>`,{headers:{"Content-Type":"text/html"}});
}});
const manifest=join(run,"manifest-behavior.json");writeFileSync(manifest,JSON.stringify({pageOrigin:site.url.origin,apiOrigin:"http://127.0.0.1:9",profilePhase:"behavior"}));
const children:ReturnType<typeof Bun.spawn>[]=[];
const spawn=(args:string[])=>{const child=Bun.spawn(args,{cwd:root,stdout:"inherit",stderr:"inherit",stdin:"ignore"});children.push(child);return child;};
const stop=()=>{for(const child of children)if(child.exitCode===null)execFileSync("taskkill",["/PID",String(child.pid),"/T","/F"],{timeout:10000,stdio:"pipe"});};
const deadline=setTimeout(()=>{console.error("STALE: owned G4 phase");stop();},80000);
try{
 const save=spawn(["python",join(import.meta.dir,"OwnedDialog.py"),"save",run,join(run,"download.txt")]);
 const open=spawn(["python",join(import.meta.dir,"OwnedDialog.py"),"open",run,join(run,"upload.txt")]);
 const cancel=spawn(["python",join(import.meta.dir,"OwnedDialog.py"),"save",run,join(run,"cancelled.txt"),"--after","G4 starting cancellable transfer"]);
 step("starting actual native content, trusted UI and owned common dialog observers");
 const native=spawn(["python",join(import.meta.dir,"Run.py"),"--mode","product-profile","--manifest",manifest,"--owned-root",run,"--no-build"]);
 assert.equal(await native.exited,0);assert.equal(await save.exited,0);assert.equal(await open.exited,0);assert.equal(await cancel.exited,0);
 const evidence=JSON.parse(readFileSync(join(run,"g4-evidence.json"),"utf8"));assert.equal(evidence.error,undefined);
 assert.equal(readFileSync(join(run,"download.txt"),"utf8"),download);assert.deepEqual(uploads,[upload]);assert.equal(downloadRequests,2);
 for(const name of ["dialog-save.json","dialog-open.json"])assert(existsSync(join(run,name)));
 writeFileSync(join(run,"transfer-observations.json"),JSON.stringify({downloadRequests,downloadBytes:download.length,uploadedBytes:uploads[0]!.length,save:JSON.parse(readFileSync(join(run,"dialog-save.json"),"utf8")),open:JSON.parse(readFileSync(join(run,"dialog-open.json"),"utf8"))},null,2));
 step("PASS: native link/history/reload/stop, denied/stale download, actual Save As and upload bytes, origin-specific allow-once permission");
}finally{clearTimeout(deadline);stop();await site.stop(true);execFileSync("python",[join(import.meta.dir,"CleanupProfile.py"),run],{cwd:root,timeout:15000,stdio:"inherit"});}
