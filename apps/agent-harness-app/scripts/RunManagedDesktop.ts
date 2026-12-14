/** Fixed local Windows normal launcher. Provider values are resolved only by the compiled Rust outer. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join,resolve } from "node:path";

if(process.platform!=="win32"||process.arch!=="x64"||process.argv.length!==2)throw new Error("managed_desktop_run_refused");
const native=resolve(import.meta.dir,"../src-tauri"),debug=join(native,"target/debug");
const bytes=readFileSync(join(native,"resources/managed/install.json"),"utf8");
const manifest=JSON.parse(bytes) as {directory?:unknown,normal?:{outer?:{path?:unknown,digest?:unknown}}};
if(typeof manifest.directory!=="string"||!/^[a-f0-9]{64}$/.test(manifest.directory)||manifest.normal?.outer?.path!=="normal-outer.exe"||typeof manifest.normal.outer.digest!=="string"||!/^[a-f0-9]{64}$/.test(manifest.normal.outer.digest))throw new Error("managed_desktop_run_refused");
const outer=join(debug,"managed",manifest.directory,"normal-outer.exe");
if(createHash("sha256").update(readFileSync(outer)).digest("hex")!==manifest.normal.outer.digest)throw new Error("managed_desktop_run_refused");
// Standard parent inheritance is solely for this fixed Rust outer. No JS env lookup, dotenv or key enumeration.
// The outer validates its compiled closure and clears every downstream child environment.
const child=Bun.spawn([outer],{cwd:debug,stdin:"ignore",stdout:"inherit",stderr:"inherit",windowsHide:true});
const deadline=setTimeout(()=>{console.error("STALE: normal_desktop_startup");child.kill()},40000);
try{if(await child.exited!==0)throw new Error("managed_desktop_run_refused")}finally{clearTimeout(deadline)}
