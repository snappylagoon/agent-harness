import { pruneManagedGenerations } from "./ManagedActiveResources";
import { refreshDesktopShortcut } from "./DesktopShortcut";
import { dirname,join,resolve,delimiter } from "node:path";
import { homedir } from "node:os";
import { runManagedBuildStage } from "./BuildStage";
import { antigravityBuildEnvironment } from "../../../packages/harnesses/src/acp/AntigravityRuntime";
import { codexBuildEnvironment } from "../../../packages/harnesses/src/codex/Runtime";

if (process.platform!=="win32"||process.argv.length!==2) throw new Error("managed_desktop_build_refused");
const app=resolve(import.meta.dir,".."),root=resolve(app,"../.."),started=Date.now();
const sysRoot=process.env.SystemRoot??"C:/Windows",sysDrive=process.env.SystemDrive??(/^[A-Za-z]:/.exec(sysRoot)?.[0]??"C:");
const env={...codexBuildEnvironment(process.env),...antigravityBuildEnvironment(process.env),SystemRoot:sysRoot,SystemDrive:sysDrive,ProgramData:process.env.ProgramData??`${sysDrive}/ProgramData`,ProgramFiles:process.env.ProgramFiles??`${sysDrive}/Program Files`,"ProgramFiles(x86)":process.env["ProgramFiles(x86)"]??`${sysDrive}/Program Files (x86)`,USERPROFILE:process.env.USERPROFILE??homedir(),...(process.env.TEMP?{TEMP:process.env.TEMP}:{}),...(process.env.TMP?{TMP:process.env.TMP}:{}),PATH:[dirname(process.execPath),join(homedir(),".cargo/bin"),`${sysDrive}/Windows/system32`,`${sysDrive}/Program Files/Git/cmd`].join(delimiter),PATHEXT:".COM;.EXE;.BAT;.CMD",CARGO_HOME:join(homedir(),".cargo"),RUSTUP_HOME:join(homedir(),".rustup"),...Object.fromEntries(["AGENT_HARNESS_MODEL_LABS","AGENT_HARNESS_MODEL_PROVIDERS","AGENT_HARNESS_DEV_AWS_PROFILE","AGENT_HARNESS_MODEL_PROFILE"].flatMap(name=>process.env[name]?[[name,process.env[name]]]:[]))};
// Fail closed if Windows cannot report the running generation paths.
try {
  const scan = Bun.spawnSync([join(sysRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    "-NoProfile", "-NonInteractive", "-Command",
    "$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process | ForEach-Object { if ($_.ExecutablePath -match '[\\\\/]managed[\\\\/]([0-9a-f]{64})[\\\\/]') { $Matches[1] } }"],
    { timeout: 15000, windowsHide: true });
  if (scan.exitCode !== 0) throw new Error("process scan failed");
  const live = new Set(scan.stdout.toString().trim().toLowerCase().split(/\s+/));
  console.log("Removed obsolete managed generations", pruneManagedGenerations(join(app, "src-tauri"), live));
} catch {
  console.warn("Skipping managed generation cleanup because build ownership could not be verified");
}
for(const [step,args] of [
  ["prepare",["--no-install","--no-env-file",join(import.meta.dir,"PrepareManagedDesktop.ts")]],
  ["embedded build",["--no-install","--no-env-file",join(dirname(Bun.resolveSync("@tauri-apps/cli/package.json",import.meta.dir)),"tauri.js"),"build","--debug","--no-bundle","--ci"]],
] as const){
  console.log(`START ${step}`);
  const child=Bun.spawn([join(env.SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe"),"-NoProfile","-NonInteractive","-File",join(import.meta.dir,"ManagedBuildProcess.ps1"),"-Program",process.execPath,"-WorkingDirectory",step==="prepare"?root:app,"-ArgumentsBase64",Buffer.from(JSON.stringify(args)).toString("base64")],{cwd:root,env,stdin:"pipe",stdout:"inherit",stderr:"inherit",windowsHide:true});
  const progress=setInterval(()=>console.log(`PROGRESS ${step} elapsed=${Math.round((Date.now()-started)/1000)}s`),10000);
  try{await runManagedBuildStage({exited:child.exited,async stopTree(){child.stdin.write("STOP\n");child.stdin.end();if(await child.exited!==124)throw new Error("build_tree_stop_unconfirmed");}},step,step==="embedded build"?600000:240000);}finally{clearInterval(progress);try{child.stdin.end()}catch{}}
  console.log(`END ${step}`);
}
refreshDesktopShortcut(root);
