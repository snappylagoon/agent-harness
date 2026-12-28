import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { profilePluginsSource } from "./ModelSource";
import { sidecarFileName } from "./Triple";

const APP = resolve(import.meta.dir, "..");
const ROOT = resolve(APP, "..", "..");
const workspaceCheck = Bun.spawnSync([process.execPath, "--no-install", "--no-env-file", join(ROOT, "scripts", "EnsureWorkspace.ts")], {
  cwd: ROOT,
  stdin: "ignore",
  stdout: "inherit",
  stderr: "inherit",
  windowsHide: true,
});
if (workspaceCheck.exitCode !== 0) {
  console.error("the workspace is not linked: run `bun install` at the repository root");
  process.exit(1);
}
const args = process.argv.slice(2);
if (process.platform === "win32") {
  if (args.length !== 0) throw new Error("managed Windows preparation accepts no entry or packed-tier override");
  const managed = Bun.spawn([process.execPath,"--no-install","--no-env-file",join(import.meta.dir,"PrepareManagedDesktop.ts")],{cwd:ROOT,stdin:"ignore",stdout:"inherit",stderr:"inherit"});
  process.exit(await managed.exited);
}
const entry = args.includes("--entry") ? args[args.indexOf("--entry") + 1]! : join(ROOT, "apps/agent-harness-api/src/Sidecar.ts");
const plugins = join(ROOT, "apps/agent-harness-api/resources/plugins.desktop.yaml");

const copy = (from: string, to: string): void => {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  console.log(`${from} -> ${to}`);
};

copy(plugins, join(APP, "src-tauri/resources/plugins.yaml"));
copy(join(ROOT, "config/model_labs.yaml"), join(APP, "src-tauri/resources/model_labs.yaml"));
copy(join(ROOT, "config/model_providers.yaml"), join(APP, "src-tauri/resources/model_providers.yaml"));
copy(join(ROOT, "config/system_prompt.md"), join(APP, "src-tauri/resources/system_prompt.md"));
const profilePlugins = profilePluginsSource(ROOT, process.env);
if (profilePlugins !== null) copy(profilePlugins, join(APP, "src-tauri/resources/profile_plugins.yaml"));

const speechEngine = Bun.spawnSync([process.execPath, "--no-install", "--no-env-file", join(ROOT, "scripts", "PackageEngine.ts"), join(APP, "src-tauri/resources")], {
  cwd: ROOT,
  stdin: "ignore",
  stdout: "inherit",
  stderr: "pipe",
  windowsHide: true,
});
if (speechEngine.exitCode !== 0) {
  throw new Error(speechEngine.stderr.toString().trim() || `speech engine packaging failed (exit ${speechEngine.exitCode})`);
}

if (!args.includes("--no-compile")) {
  const out = join(APP, "src-tauri", sidecarFileName());
  mkdirSync(dirname(out), { recursive: true });
  const build = Bun.spawnSync(["bun", join(ROOT, "scripts/BuildSidecar.ts"), entry, out, "--minify", "--registered-workers"], {
    cwd: ROOT,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (build.exitCode !== 0) {
    console.error(`the sidecar build failed (exit ${build.exitCode})`);
    process.exit(build.exitCode ?? 1);
  }
  console.log(`built ${out}`);
}
