/** Fixed Windows local installation; complete script closures, never Bun --compile or arbitrary entries. */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { devAwsEnv, devPortEnv, modelSource } from "./ModelSource";
import { gitBuildId } from "../../agent-harness-api/src/Version";
import { packageEngine } from "../../../scripts/PackageEngine";
import { antigravityBuildEnvironment } from "../../../packages/harnesses/src/acp/AntigravityRuntime";
import { codexBuildEnvironment } from "../../../packages/harnesses/src/codex/Runtime";

const root = resolve(import.meta.dir, "../../.."), native = join(root, "apps/agent-harness-app/src-tauri");
if (process.platform !== "win32" || process.arch !== "x64" || process.argv.length !== 2) throw new Error("managed_desktop_preparation_refused");
const resources = join(native, "resources/managed"), stage = join(resources, `stage-${randomUUID()}`);
mkdirSync(stage, { recursive: true });
const start = Date.now();
const progress = (step: string) => console.log(`managed preparation ${step} elapsed=${Math.round((Date.now() - start) / 1000)}s`);
async function run(step: string, program: string, args: string[], compilerSource?: string, extraEnv: Record<string, string> = {}) {
  progress(step);
  const child = Bun.spawn([program, ...args], { cwd: root, env: { SystemRoot: process.env.SystemRoot ?? "C:/Windows", PATH: `${join(homedir(), ".cargo/bin")};C:/Windows/system32;C:/Program Files/Git/cmd`, ...(compilerSource ? { NORMAL_PROVIDER_BUILD_SOURCE: compilerSource } : {}), ...extraEnv }, stdin: "ignore", stdout: "inherit", stderr: "inherit", windowsHide: true });
  const timer = setInterval(() => progress(step), 10000);
  const deadline = setTimeout(() => { console.error(`STALE: ${step}`); child.kill(); }, 120000);
  try { if (await child.exited !== 0) throw new Error(`managed preparation failed: ${step}`); } finally { clearInterval(timer); clearTimeout(deadline); }
}
const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const asset = (path: string) => ({ path: path.replaceAll("\\", "/"), digest: hash(join(stage, path)), bytes: Bun.file(join(stage, path)).size });
// ONE build id for the driver and the engine, read once before either is built: each BuildSidecar run reading git itself could see another sha or another dirty flag
// in the seconds between them and fail the closure check below (managed_build_identity_changed).
const buildId = gitBuildId(root);
for (const [role, entry] of [["driver", "scripts/selfedit/DesktopControllerEntry.ts"], ["engine", "apps/agent-harness-api/src/ManagedDesktopEntry.ts"]] as const) {
  mkdirSync(join(stage, role));
  await run(`bundle ${role}`, process.execPath, ["--no-install", "--no-env-file", join(root, "scripts/BuildSidecar.ts"), join(root, entry), join(stage, role, `${role}.js`), "--script", "--minify", "--build-id", buildId, ...(role === "engine" ? ["--registered-workers"] : [])], undefined, role === "engine" ? { ...devAwsEnv(process.env), ...devPortEnv(process.env), ...codexBuildEnvironment(process.env), ...antigravityBuildEnvironment(process.env) } : {});
}
// The engine runs with a cleared environment, so the model files are chosen here, at build time (ModelSource.ts, docs/MODELS.md, "Profiles"):
// AGENT_HARNESS_MODEL_LABS / AGENT_HARNESS_MODEL_PROVIDERS, or AGENT_HARNESS_MODEL_PROFILE=<name> for config/profiles/<name>/, replace the shipped copies in config/.
for (const name of ["model_labs.yaml", "model_providers.yaml"] as const) copyFileSync(modelSource(root, name, process.env), join(stage, "engine", name));
copyFileSync(join(root, "config", "system_prompt.md"), join(stage, "engine", "system_prompt.md"));
progress("copy measured Bun runtime");
mkdirSync(join(stage, "runtime")); copyFileSync(process.execPath, join(stage, "runtime/bun.exe"));
// The speech engine (docs/COMPILED_BUILD.md): a node_modules-shaped tree beside the runtime, in the version directory the Tauri mapping already bundles. Every file is
// hashed below; the content digest covers them, so a changed engine makes a new version directory. The descriptor shape is unchanged.
progress("package speech engine");
const engineFolder = await packageEngine(root, stage);
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
const speechFiles = engineFolder === null ? [] : walk(join(stage, "speech-engine")).map(file => asset(relative(stage, file))).sort((a, b) => a.path.localeCompare(b.path));
await run("compile native owner", join(homedir(), ".cargo/bin/rustc.exe"), ["--edition", "2021", "-O", join(root, "scripts/selfedit/PromotionLease.rs"), "-o", join(stage, "owner.exe")]);
const closure = (role: "driver" | "engine") => {
  const value = JSON.parse(readFileSync(join(stage, role, `${role}.js.manifest.json`), "utf8"));
  if (value.version !== 1 || value.tier !== "trusted_bun_script" || value.runtime.digest !== hash(process.execPath)) throw new Error("managed_closure_refused");
  const assets = [...value.assets, ...(role === "engine" ? ["model_labs.yaml", "model_providers.yaml", "system_prompt.md"].map(name => ({ ...asset(`engine/${name}`), path: name })) : [])];
  return { buildId: value.buildId as string, entry: asset(`${role}/${role}.js`), assets };
};
const driver = closure("driver"), engine = closure("engine");
if (driver.buildId !== engine.buildId || !/^[a-f0-9]{40}(?:-dirty)?$/.test(engine.buildId)) throw new Error("managed_build_identity_changed");
// Select only the shipped fixed provider references, never environment values or user catalogue overrides.
const providers = (Bun.YAML.parse(readFileSync(join(stage,"engine/model_providers.yaml"),"utf8")) as {providers?:unknown}).providers;
if (!Array.isArray(providers)) throw new Error("managed_provider_references_refused");
const known = [["deepseek","secret:env:DEEPSEEK_API_KEY","deepseek_env"],["openrouter","secret:env:OPENROUTER_API_KEY","openrouter_env"]] as const;
const references = known.flatMap(([id,reference,wire]) => {
  const rows=providers.filter((value:unknown)=>typeof value==="object"&&value!==null&&(value as {id?:unknown}).id===id);
  if(rows.length>1)throw new Error("managed_provider_references_refused");
  if(rows.length===0)return [];
  if((rows[0] as {credential_ref?:unknown}).credential_ref!==reference)throw new Error("managed_provider_references_refused");
  return [wire];
});
const referenceWire=references.length?references.join(","):"none";
const helper=asset("owner.exe"),runtime=asset("runtime/bun.exe");
const engineAssets=engine.assets.map(value=>({...value,path:`engine/${value.path}`}));
const rustFile=(value:ReturnType<typeof asset>)=>`(${JSON.stringify(value.path)},${JSON.stringify(value.digest)},${value.bytes})`;
const buildSource=join(stage,"normal-build.rs");
const appIdentifier=(JSON.parse(readFileSync(join(native,"tauri.conf.json"),"utf8")) as {identifier:string}).identifier;
if(appIdentifier!=="com.agentharness.desktop")throw new Error("managed_application_identity_refused");
writeFileSync(buildSource,`pub const BUILD_ID:&str=${JSON.stringify(engine.buildId)};\npub const REFERENCES:&str=${JSON.stringify(referenceWire)};\npub const APP_IDENTIFIER:&str=${JSON.stringify(appIdentifier)};\npub const HELPER_DIGEST:&str=${JSON.stringify(helper.digest)};\npub const RUNTIME:(&str,&str,u64)=${rustFile(runtime)};\npub const ENTRY:(&str,&str,u64)=${rustFile(engine.entry)};\npub const ASSETS:&[(&str,&str,u64)]=&[${engineAssets.map(rustFile).join(",")}];\n`,{flag:"wx"});
await run("compile fixed normal outer",join(homedir(),".cargo/bin/rustc.exe"),["--edition","2021","-O",join(root,"scripts/selfedit/ManagedDesktopOuter.rs"),"-o",join(stage,"normal-outer.exe")],buildSource);
rmSync(buildSource);
const normalOuter=asset("normal-outer.exe");
writeFileSync(join(stage,"normal-engine.json"),JSON.stringify({version:1,kind:"normal_desktop_engine",buildId:engine.buildId,outer:normalOuter,runtime,entry:engine.entry,assets:engineAssets,references}),{flag:"wx"});
const normal={outer:normalOuter,manifest:asset("normal-engine.json"),references:referenceWire};
const content = { version: 1, tier: "trusted_bun_script", buildId: engine.buildId, helper, runtime, driver, engine, normal };
const version = createHash("sha256").update(JSON.stringify(content)).update(JSON.stringify(speechFiles)).digest("hex");
const versionRoot = join(resources, version);
if (![stage, versionRoot].every(path => resolve(path).startsWith(`${resolve(resources)}${sep}`))) throw new Error("managed_stage_publication_refused");
// Reusing a prior version never overwrites it; a different content identity gets a new directory.
if (existsSync(versionRoot)) {
  const files = [content.helper, content.runtime, normal.outer,normal.manifest,...[driver,engine].flatMap(value => [value.entry,...value.assets.map(item=>({...item,path:join(value===driver?"driver":"engine",item.path)}))])];
  for (const file of [...files, ...speechFiles]) if(hash(join(versionRoot,file.path))!==file.digest)throw new Error("managed_existing_version_refused");
  if (!resolve(stage).startsWith(`${resolve(resources)}${sep}`) || !stage.includes("stage-")) throw new Error("managed_stage_cleanup_refused");
  rmSync(stage,{recursive:true});
} else {
  try { renameSync(stage, versionRoot); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    // Use the Windows filesystem provider for the directory publication Bun refused. Never merge into an existing version.
    await run("publish managed resources", join(process.env.SystemRoot ?? "C:/Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", "& { param($source, $destination) $ErrorActionPreference = 'Stop'; if (Test-Path -LiteralPath $destination) { throw 'managed_version_exists' }; Move-Item -LiteralPath $source -Destination $destination -ErrorAction Stop }", stage, versionRoot]);
    if (existsSync(stage) || !existsSync(join(versionRoot, engine.entry.path))) throw new Error("managed_stage_publication_refused");
  }
}
const descriptor = JSON.stringify({ ...content, directory: version });
const temporary = join(resources, `install-${randomUUID()}.partial`);
writeFileSync(temporary, descriptor, { flag: "wx" });
renameSync(temporary, join(resources, "install.json"));
progress(`ready ${version}`);
