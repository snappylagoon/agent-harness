/** Local embedded Windows build. No installer/signing tier, fixture config, alternate entry or live app action. */
import { dirname,join,resolve,delimiter } from "node:path";
import { homedir } from "node:os";

if (process.platform!=="win32"||process.argv.length!==2) throw new Error("managed_desktop_build_refused");
const app=resolve(import.meta.dir,".."),root=resolve(app,"../.."),started=Date.now();
const env={SystemRoot:process.env.SystemRoot??"C:/Windows",PATH:[dirname(process.execPath),join(homedir(),".cargo/bin"),"C:/Windows/system32","C:/Program Files/Git/cmd"].join(delimiter),CARGO_HOME:join(homedir(),".cargo"),RUSTUP_HOME:join(homedir(),".rustup")};
for(const [step,args] of [
  ["prepare",["--no-install","--no-env-file",join(import.meta.dir,"PrepareManagedDesktop.ts")]],
  ["embedded build",["--no-install","--no-env-file",join(dirname(Bun.resolveSync("@tauri-apps/cli/package.json",import.meta.dir)),"tauri.js"),"build","--debug","--no-bundle","--ci"]],
] as const){
  console.log(`START ${step}`);
  const child=Bun.spawn([process.execPath,...args],{cwd:step==="prepare"?root:app,env,stdin:"ignore",stdout:"inherit",stderr:"inherit",windowsHide:true});
  const progress=setInterval(()=>console.log(`PROGRESS ${step} elapsed=${Math.round((Date.now()-started)/1000)}s`),10000);
  // A clean checkout compiles the complete Rust dependency graph; retain a bounded cold-build window.
  const timeout=setTimeout(()=>{
    console.error(`STALE: ${step}`);
    if(child.exitCode!==null)return;
    const stopped=Bun.spawnSync([join(env.SystemRoot,"System32/taskkill.exe"),"/PID",String(child.pid),"/T","/F"],{env,stdin:"ignore",stdout:"ignore",stderr:"inherit",windowsHide:true,timeout:10000});
    if(stopped.exitCode!==0){console.error(`build process tree stop unconfirmed: ${step}`);child.kill();}
  },step==="embedded build"?600000:240000);
  try{const code=await child.exited;if(code!==0)throw new Error(`managed_desktop_build_failed_${step}`)}finally{clearInterval(progress);clearTimeout(timeout)}
  console.log(`END ${step}`);
}
