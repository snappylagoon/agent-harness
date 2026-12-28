import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { MODEL_PROFILE_ENV, defaultAgentModelEnv, operationModelsEnv, devAwsEnv, devPortEnv, modelSource, profilePluginsSource } from "./ModelSource";
import { stageActiveManagedGeneration } from "./ManagedActiveResources";
import { ManagedPreparationCache, buildKey, fileDigest, treeDigest } from "./ManagedPreparationCache";
import { managedWorkspaceInventory, managedWorkspaceKey } from "./ManagedWorkspaceInventory";
import { gitBuildId } from "@agent-harness/api";
import { antigravityBuildEnvironment, codexBuildEnvironment } from "@agent-harness/harnesses/BuildEnvironment";
import { localDigest } from "./LocalModules";

const root = resolve(import.meta.dir, "../../.."), native = join(root, "apps/agent-harness-app/src-tauri");
type SpeechPlan = { readonly target: string; readonly packages: readonly { readonly name: string; readonly dir: string }[] };
const speechPlan = (): { readonly plan: SpeechPlan | null; readonly workerEntry: string } => {
  const result = Bun.spawnSync([process.execPath, "--no-install", "--no-env-file", join(root, "scripts", "PackageEngine.ts"), "--plan", "win32-x64"], { cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString().trim() || result.stdout.toString().trim() || `speech engine plan failed (exit ${result.exitCode})`);
  return JSON.parse(result.stdout.toString()) as { readonly plan: SpeechPlan | null; readonly workerEntry: string };
};
const packageSpeechEngine = async (out: string, target: string, report: string): Promise<void> => {
  const child = Bun.spawn([process.execPath, "--no-install", "--no-env-file", join(root, "scripts", "PackageEngine.ts"), out, target, "--record-inputs", report], { cwd: root, stdin: "ignore", stdout: "inherit", stderr: "pipe", windowsHide: true });
  const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(stderr.trim() || `speech engine packaging failed (exit ${code})`);
};
if (process.platform !== "win32" || process.arch !== "x64" || process.argv.length !== 2) throw new Error("managed_desktop_preparation_refused");
const resources = join(native, "resources/managed"), stage = join(resources, `stage-${randomUUID()}`);
mkdirSync(stage, { recursive: true });
const start = Date.now();
const progress = (step: string) => console.log(`managed preparation ${step} elapsed=${Math.round((Date.now() - start) / 1000)}s`);
const sysRoot = process.env.SystemRoot ?? "C:/Windows";
const sysDrive = process.env.SystemDrive ?? (/^[A-Za-z]:/.exec(sysRoot)?.[0] ?? "C:");
const buildEnv = {
  SystemRoot: sysRoot,
  SystemDrive: sysDrive,
  ProgramData: process.env.ProgramData ?? `${sysDrive}/ProgramData`,
  ProgramFiles: process.env.ProgramFiles ?? `${sysDrive}/Program Files`,
  "ProgramFiles(x86)": process.env["ProgramFiles(x86)"] ?? `${sysDrive}/Program Files (x86)`,
  USERPROFILE: process.env.USERPROFILE ?? homedir(),
  ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
  ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
  PATH: `${join(homedir(), ".cargo/bin")};${sysDrive}/Windows/system32;${sysDrive}/Program Files/Git/cmd`,
};
async function run(step: string, program: string, args: string[], compilerSource?: string, extraEnv: Record<string, string> = {}) {
  progress(step);
  const child = Bun.spawn([program, ...args], { cwd: root, env: { ...buildEnv, ...(compilerSource ? { NORMAL_PROVIDER_BUILD_SOURCE: compilerSource } : {}), ...extraEnv }, stdin: "ignore", stdout: "inherit", stderr: "inherit", windowsHide: true });
  const timer = setInterval(() => progress(step), 10000);
  const deadline = setTimeout(() => { console.error(`STALE: ${step}`); child.kill(); }, 120000);
  try { if (await child.exited !== 0) throw new Error(`managed preparation failed: ${step}`); } finally { clearInterval(timer); clearTimeout(deadline); }
}
const hash = fileDigest;
const asset = (path: string) => ({ path: path.replaceAll("\\", "/"), digest: hash(join(stage, path)), bytes: Bun.file(join(stage, path)).size });
const buildId = gitBuildId(root);
const runtimeDigest = hash(process.execPath);
const cache = new ManagedPreparationCache(root, join(resources, "build-cache"));
const cacheStep = async (name: string, key: unknown, build: (output: string) => Promise<readonly string[] | null>): Promise<void> => {
  const result = await cache.stage(name, key, stage, build);
  progress(`${name}: ${result}`);
};
const inventory = managedWorkspaceInventory(root);
const workspaceKey = managedWorkspaceKey(root, inventory);
for (const [role, entry] of [["driver", "scripts/selfedit/DesktopControllerEntry.ts"], ["engine", "apps/agent-harness-api/src/ManagedDesktopEntry.ts"]] as const) {
  const extraEnv = role === "engine" ? { ...(process.env[MODEL_PROFILE_ENV] ? { [MODEL_PROFILE_ENV]: process.env[MODEL_PROFILE_ENV] } : {}), ...devAwsEnv(process.env), ...devPortEnv(process.env), ...defaultAgentModelEnv(root, process.env), ...operationModelsEnv(root, process.env), ...codexBuildEnvironment(process.env), ...antigravityBuildEnvironment(process.env) } : {};
  await cacheStep(role, [buildId, workspaceKey, process.execPath, runtimeDigest, entry, extraEnv, role === "engine" ? localDigest(root, process.env) : null], async output => {
    mkdirSync(join(output, role));
    await run(`bundle ${role}`, process.execPath, ["--no-install", "--no-env-file", join(root, "scripts/BuildSidecar.ts"), join(root, entry), join(output, role, `${role}.js`), "--script", "--minify", "--record-inputs", "--build-id", buildId, ...(role === "engine" ? ["--registered-workers"] : [])], undefined, extraEnv);
    const report = join(output, role, ".build-inputs.json");
    const inputs = JSON.parse(readFileSync(report, "utf8")) as string[] | null;
    rmSync(report);
    return inputs;
  });
}
for (const name of ["model_labs.yaml", "model_providers.yaml"] as const) copyFileSync(modelSource(root, name, process.env), join(stage, "engine", name));
const profilePlugins = profilePluginsSource(root, process.env);
if (profilePlugins !== null) copyFileSync(profilePlugins, join(stage, "engine", "profile_plugins.yaml"));
copyFileSync(join(root, "config", "system_prompt.md"), join(stage, "engine", "system_prompt.md"));
progress("copy measured Bun runtime");
mkdirSync(join(stage, "runtime")); copyFileSync(process.execPath, join(stage, "runtime/bun.exe"));
const speechPlanResult = speechPlan();
const speech = speechPlanResult.plan;
if (speech !== null) {
  const speechTarget = speech.target;
  const packageInputs = speech.packages.map(item => [item.name, treeDigest(item.dir)]);
  const workerInputs = [speechPlanResult.workerEntry, "packages/host/src/speech/Catalogue.ts", "scripts/PackageEngine.ts", "bun.lock"];
  await cacheStep("speech", [runtimeDigest, speechTarget, packageInputs, buildKey(inventory), workerInputs.map(path => hash(join(root, path)))], async output => {
    progress("package speech engine");
    const report = join(output, "..", `speech-inputs-${randomUUID()}.json`);
    try {
      await packageSpeechEngine(output, speechTarget, report);
      return existsSync(report) ? JSON.parse(readFileSync(report, "utf8")) as readonly string[] | null : null;
    } finally {
      rmSync(report, { force: true });
    }
  });
}
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
const speechFiles = speech === null ? [] : walk(join(stage, "speech-engine")).map(file => asset(relative(stage, file))).sort((a, b) => a.path.localeCompare(b.path));
const rustc = join(homedir(), ".cargo/bin/rustc.exe");
const toolchain = Bun.spawnSync([rustc, "--version", "--verbose"], { cwd: root, env: buildEnv, timeout: 10000 });
if (toolchain.exitCode !== 0) throw new Error("managed_cache_toolchain_unavailable");
const nativeInputs = [toolchain.stdout.toString(), buildEnv, treeDigest(join(native, "src")), treeDigest(join(root, "scripts/selfedit"), name => name.endsWith(".rs"))];
await cacheStep("native-owner", nativeInputs, async output => {
  await run("compile native owner", rustc, ["--edition", "2021", "-O", join(root, "scripts/selfedit/PromotionLease.rs"), "-o", join(output, "owner.exe")]);
  return [];
});
const closure = (role: "driver" | "engine") => {
  const value = JSON.parse(readFileSync(join(stage, role, `${role}.js.manifest.json`), "utf8"));
  if (value.version !== 1 || value.tier !== "trusted_bun_script" || value.runtime.digest !== runtimeDigest) throw new Error("managed_closure_refused");
  const assets = [...value.assets, ...(role === "engine" ? ["model_labs.yaml", "model_providers.yaml", "system_prompt.md", ...(existsSync(join(stage, "engine", "profile_plugins.yaml")) ? ["profile_plugins.yaml"] : [])].map(name => ({ ...asset(`engine/${name}`), path: name })) : [])];
  return { buildId: value.buildId as string, entry: asset(`${role}/${role}.js`), assets };
};
const driver = closure("driver"), engine = closure("engine");
if (driver.buildId !== engine.buildId || !/^[a-f0-9]{40}(?:-dirty)?$/.test(engine.buildId)) throw new Error("managed_build_identity_changed");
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
await cacheStep("normal-outer", [nativeInputs, hash(buildSource)], async output => {
  await run("compile fixed normal outer", rustc, ["--edition", "2021", "-O", join(root, "scripts/selfedit/ManagedDesktopOuter.rs"), "-o", join(output, "normal-outer.exe")], buildSource);
  return [];
});
rmSync(buildSource);
const normalOuter=asset("normal-outer.exe");
writeFileSync(join(stage,"normal-engine.json"),JSON.stringify({version:1,kind:"normal_desktop_engine",buildId:engine.buildId,outer:normalOuter,runtime,entry:engine.entry,assets:engineAssets,references}),{flag:"wx"});
const normal={outer:normalOuter,manifest:asset("normal-engine.json"),references:referenceWire};
const content = { version: 1, tier: "trusted_bun_script", buildId: engine.buildId, helper, runtime, driver, engine, normal };
const version = createHash("sha256").update(JSON.stringify(content)).update(JSON.stringify(speechFiles)).digest("hex");
const versionRoot = join(resources, version);
if (![stage, versionRoot].every(path => resolve(path).startsWith(`${resolve(resources)}${sep}`))) throw new Error("managed_stage_publication_refused");
if (existsSync(versionRoot)) {
  const files = [content.helper, content.runtime, normal.outer,normal.manifest,...[driver,engine].flatMap(value => [value.entry,...value.assets.map(item=>({...item,path:join(value===driver?"driver":"engine",item.path)}))])];
  for (const file of [...files, ...speechFiles]) if(hash(join(versionRoot,file.path))!==file.digest)throw new Error("managed_existing_version_refused");
  if (!resolve(stage).startsWith(`${resolve(resources)}${sep}`) || !stage.includes("stage-")) throw new Error("managed_stage_cleanup_refused");
  rmSync(stage,{recursive:true});
} else {
  try { renameSync(stage, versionRoot); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    await run("publish managed resources", join(process.env.SystemRoot ?? "C:/Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", "& { param($source, $destination) $ErrorActionPreference = 'Stop'; if (Test-Path -LiteralPath $destination) { throw 'managed_version_exists' }; Move-Item -LiteralPath $source -Destination $destination -ErrorAction Stop }", stage, versionRoot]);
    if (existsSync(stage) || !existsSync(join(versionRoot, engine.entry.path))) throw new Error("managed_stage_publication_refused");
  }
}
progress("stage active managed resources");
stageActiveManagedGeneration(resources, { ...content, directory: version });
progress(`ready ${version}`);
