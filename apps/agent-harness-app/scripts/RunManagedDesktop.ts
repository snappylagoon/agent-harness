import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { awaitDesktopLaunch } from "../../../scripts/StopStaleDesktop";
import { ACTIVE_MANAGED_DIRECTORY } from "./ManagedActiveResources";

const preview = process.argv.length === 3 && process.argv[2] === "--preview";
if(process.platform!=="win32"||process.arch!=="x64"||(!preview && process.argv.length!==2))throw new Error("managed_desktop_run_refused");
const native=resolve(import.meta.dir,"../src-tauri"),debug=join(native,"target/debug");
const bytes=readFileSync(join(native,"resources/managed",ACTIVE_MANAGED_DIRECTORY,"install.json"),"utf8");
const manifest=JSON.parse(bytes) as {directory?:unknown,normal?:{outer?:{path?:unknown,digest?:unknown}}};
if(typeof manifest.directory!=="string"||!/^[a-f0-9]{64}$/.test(manifest.directory)||manifest.normal?.outer?.path!=="normal-outer.exe"||typeof manifest.normal.outer.digest!=="string"||!/^[a-f0-9]{64}$/.test(manifest.normal.outer.digest))throw new Error("managed_desktop_run_refused");
const outer=join(debug,"managed",manifest.directory,"normal-outer.exe");
if(createHash("sha256").update(readFileSync(outer)).digest("hex")!==manifest.normal.outer.digest)throw new Error("managed_desktop_run_refused");
if (preview) {
  const roaming = process.env.APPDATA;
  if (!roaming) throw new Error("Missing APPDATA for desktop preview");
  const data = join(roaming, "com.agentharness.desktop-preview");
  mkdirSync(data, { recursive: true });
  process.env.AGENT_HARNESS_DATA_DIR = data;
  console.log("Using separate desktop preview data at " + data);
}
await awaitDesktopLaunch(join(debug, "managed", manifest.directory, "owner.exe"), preview);
const child=Bun.spawn([outer],{cwd:debug,env:{...process.env},stdin:"ignore",stdout:"inherit",stderr:"inherit",windowsHide:true});
const deadline=setTimeout(()=>{console.error("STALE: normal_desktop_startup");child.kill()},40000);
try {
  const code = await child.exited;
  if (code !== 0) throw new Error("Managed desktop launcher exited with code " + code + " after the build completed.");
} finally {
  clearTimeout(deadline);
}
