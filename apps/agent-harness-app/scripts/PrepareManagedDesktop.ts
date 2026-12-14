/** Fixed Windows local installation; complete script closures, never Bun --compile or arbitrary entries. */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";

const root = resolve(import.meta.dir, "../../.."), native = join(root, "apps/agent-harness-app/src-tauri");
if (process.platform !== "win32" || process.arch !== "x64" || process.argv.length !== 2) throw new Error("managed_desktop_preparation_refused");
const resources = join(native, "resources/managed"), stage = join(resources, `stage-${randomUUID()}`);
mkdirSync(stage, { recursive: true });
const start = Date.now();
const progress = (step: string) => console.log(`managed preparation ${step} elapsed=${Math.round((Date.now() - start) / 1000)}s`);
async function run(step: string, program: string, args: string[]) {
  progress(step);
  const child = Bun.spawn([program, ...args], { cwd: root, env: { SystemRoot: process.env.SystemRoot ?? "C:/Windows", PATH: `${join(homedir(), ".cargo/bin")};C:/Windows/system32;C:/Program Files/Git/cmd` }, stdin: "ignore", stdout: "inherit", stderr: "inherit", windowsHide: true });
  const timer = setInterval(() => progress(step), 10000);
  const deadline = setTimeout(() => { console.error(`STALE: ${step}`); child.kill(); }, 120000);
  try { if (await child.exited !== 0) throw new Error(`managed preparation failed: ${step}`); } finally { clearInterval(timer); clearTimeout(deadline); }
}
const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const asset = (path: string) => ({ path: path.replaceAll("\\", "/"), digest: hash(join(stage, path)), bytes: Bun.file(join(stage, path)).size });
for (const [role, entry] of [["driver", "scripts/selfedit/DesktopControllerEntry.ts"], ["engine", "apps/agent-harness-api/src/ManagedDesktopEntry.ts"]] as const) {
  mkdirSync(join(stage, role));
  await run(`bundle ${role}`, process.execPath, ["--no-install", "--no-env-file", join(root, "scripts/BuildSidecar.ts"), join(root, entry), join(stage, role, `${role}.js`), "--script", "--minify"]);
}
for (const name of ["model_labs.yaml", "model_providers.yaml", "system_prompt.md"]) copyFileSync(join(root, "config", name), join(stage, "engine", name));
progress("copy measured Bun runtime");
mkdirSync(join(stage, "runtime")); copyFileSync(process.execPath, join(stage, "runtime/bun.exe"));
await run("compile native owner", join(homedir(), ".cargo/bin/rustc.exe"), ["--edition", "2021", "-O", join(root, "scripts/selfedit/PromotionLease.rs"), "-o", join(stage, "owner.exe")]);
const closure = (role: "driver" | "engine") => {
  const value = JSON.parse(readFileSync(join(stage, role, `${role}.js.manifest.json`), "utf8"));
  if (value.version !== 1 || value.tier !== "trusted_bun_script" || value.runtime.digest !== hash(process.execPath)) throw new Error("managed_closure_refused");
  const assets = [...value.assets, ...(role === "engine" ? ["model_labs.yaml", "model_providers.yaml", "system_prompt.md"].map(name => ({ ...asset(`engine/${name}`), path: name })) : [])];
  return { buildId: value.buildId as string, entry: asset(`${role}/${role}.js`), assets };
};
const driver = closure("driver"), engine = closure("engine");
if (driver.buildId !== engine.buildId || !/^[a-f0-9]{40}(?:-dirty)?$/.test(engine.buildId)) throw new Error("managed_build_identity_changed");
const content = { version: 1, tier: "trusted_bun_script", buildId: engine.buildId, helper: asset("owner.exe"), runtime: asset("runtime/bun.exe"), driver, engine };
const version = createHash("sha256").update(JSON.stringify(content)).digest("hex");
const versionRoot = join(resources, version);
// Reusing a prior version never overwrites it; a different content identity gets a new directory.
if (existsSync(versionRoot)) {
  const files = [content.helper, content.runtime, ...[driver,engine].flatMap(value => [value.entry,...value.assets.map(item=>({...item,path:join(value===driver?"driver":"engine",item.path)}))])];
  for (const file of files) if(hash(join(versionRoot,file.path))!==file.digest)throw new Error("managed_existing_version_refused");
  if (!resolve(stage).startsWith(`${resolve(resources)}${sep}`) || !stage.includes("stage-")) throw new Error("managed_stage_cleanup_refused");
  rmSync(stage,{recursive:true});
} else renameSync(stage, versionRoot);
const descriptor = JSON.stringify({ ...content, directory: version });
const temporary = join(resources, `install-${randomUUID()}.partial`);
writeFileSync(temporary, descriptor, { flag: "wx" });
renameSync(temporary, join(resources, "install.json"));
progress(`ready ${version}`);
