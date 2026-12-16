// Prepare what `tauri build` bundles next to the app: the compiled API server under the name Tauri expects, and the plugins file it reads.
//
//   bun run sidecar [--entry <file.ts>] [--no-compile]
//
// It runs `scripts/BuildSidecar.ts` (docs/COMPILED_BUILD.md) on the entry (default: the sidecar program), writes the result to
// `src-tauri/binaries/agent-harness-api-<target triple>[.exe]`, and copies the plugins file to `src-tauri/resources/plugins.yaml`.
// `--no-compile` only writes the plugins file.
//
// The default entry is the sidecar program, `apps/agent-harness-api/src/Sidecar.ts`: the API server with every plugin module bundled and handed to the host.
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// A package added since the last `bun install` is not linked, and the build fails on an import it names: link it first (also when this is run directly).
import { packageEngine } from "../../../scripts/PackageEngine";
import { ensureWorkspace } from "../../../scripts/EnsureWorkspace";
import { sidecarFileName } from "./Triple";

const APP = resolve(import.meta.dir, "..");
const ROOT = resolve(APP, "..", "..");
if (ensureWorkspace(ROOT).length > 0) {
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
const plugins = join(ROOT, "config/plugins.desktop.yaml");

const copy = (from: string, to: string): void => {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  console.log(`${from} -> ${to}`);
};

copy(plugins, join(APP, "src-tauri/resources/plugins.yaml"));
// the model catalogue: a compiled program has no config/ folder to look in (AGENT_HARNESS_MODEL_LABS and AGENT_HARNESS_MODEL_PROVIDERS name these)
copy(join(ROOT, "config/model_labs.yaml"), join(APP, "src-tauri/resources/model_labs.yaml"));
copy(join(ROOT, "config/model_providers.yaml"), join(APP, "src-tauri/resources/model_providers.yaml"));
// the system prompt (docs/SYSTEM_PROMPT.md): edit config/system_prompt.md, then rebuild; or drop a system_prompt.md in the app data folder, which needs no rebuild
copy(join(ROOT, "config/system_prompt.md"), join(APP, "src-tauri/resources/system_prompt.md"));

// the speech engine (docs/COMPILED_BUILD.md): src-tauri/resources/speech-engine/<platform>-<arch>/, bundled by tauri.macos.conf.json and tauri.linux.conf.json; fails naming a missing package
await packageEngine(ROOT, join(APP, "src-tauri/resources"));

if (!args.includes("--no-compile")) {
  const out = join(APP, "src-tauri", sidecarFileName());
  mkdirSync(dirname(out), { recursive: true });
  const build = Bun.spawnSync(["bun", join(ROOT, "scripts/BuildSidecar.ts"), entry, out, "--minify", "--worker", join(ROOT, "packages/plugin-extractors/src/Worker.ts")], {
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
