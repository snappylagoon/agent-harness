// Package the bundled speech engine (docs/COMPILED_BUILD.md, "The bundled speech engine").
//
//   bun scripts/PackageEngine.ts <out dir> [<platform>-<arch>]
//
// Copies the engine's packages from `node_modules` into `<out>/speech-engine/<platform>-<arch>/` (a node_modules-shaped tree, with shallow Windows native artifacts) and bundles the engine worker to `worker.js` beside it, so that a Bun
// child started with that folder as its working directory resolves `transcribe-cpp`, `koffi` and the native libraries as it does in development.
// It fails, naming the package, when a package or its native file is missing. For a target with no published engine (win32-arm64) it writes nothing
// and does not fail: the driver then reports the engine as unavailable.
import { cpSync, existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { ENGINE_TARGETS, WINDOWS_ENGINE_LIBRARY, packagedNativeDirectory } from "../packages/host/src/speech/Catalogue";

/** The engine package per `<platform>-<arch>`: the host Catalogue's table (`ENGINE_TARGETS`), one home. */
export const ENGINE_PACKAGES: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(ENGINE_TARGETS).map(([key, target]) => [key, target.package]));

export type EnginePackage = { readonly name: string; readonly dir: string };
export type EnginePlan = { readonly target: string; readonly packages: readonly EnginePackage[] };

/** The file that proves a package is complete: the library `transcribe-cpp` loads, and the addon `koffi` loads. */
const nativeFile = (name: string, platform: string, target: string): string | null => {
  if (name.startsWith("@transcribe-cpp/")) return platform === "darwin" ? "libtranscribe.dylib" : platform === "win32" ? WINDOWS_ENGINE_LIBRARY : "libtranscribe.so";
  if (name.startsWith("@koromix/koffi-")) return join(target.replace("-", "_"), "koffi.node");
  return null;
};

/** The first `node_modules/<name>` found from `from` upwards; the real path, so that sibling links of an isolated install are found too. */
export function findPackage(name: string, from: string): string | null {
  let dir = resolve(from);
  for (;;) {
    for (const candidate of [join(dir, "node_modules", ...name.split("/")), ...(basename(dir) === "node_modules" ? [join(dir, ...name.split("/"))] : [])]) {
      if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Resolve every package of the target, each from the one before it as at run time (the binding, koffi from the binding, the koffi addon from koffi,
 * the native package from the binding). Null for a target with no engine; throws, naming the package, when one is missing or lacks its native file.
 */
export function planEngine(root: string, target: string, packages: Readonly<Record<string, string>> = ENGINE_PACKAGES): EnginePlan | null {
  const native = packages[target];
  if (native === undefined) return null;
  const platform = target.split("-")[0]!;
  const found: EnginePackage[] = [];
  const need = (name: string, from: string): string => {
    const dir = findPackage(name, from);
    if (dir === null) throw new Error(`speech engine: package ${name} is missing for ${target} (looked from ${from}): run \`bun install\``);
    const file = nativeFile(name, platform, target);
    if (file !== null && !existsSync(join(dir, file))) throw new Error(`speech engine: package ${name} lacks ${file} (${dir}): reinstall it`);
    found.push({ name, dir });
    return dir;
  };
  const binding = need("transcribe-cpp", join(root, "packages/host"));
  const koffi = need("koffi", binding);
  need(`@koromix/koffi-${target}`, koffi);
  need(native, binding);
  return { target, packages: found };
}

/** The engine worker: one plain file, started by the child launcher as `<bun> worker.js` with the engine folder as working directory. */
export const ENGINE_WORKER_ENTRY = "packages/host/src/speech/EngineWorker.ts";

/**
 * Copy the planned packages below `<out>/speech-engine/<target>/` and bundle the worker to `<folder>/worker.js` (the engine packages stay
 * external: they are loaded from the folder). Returns the folder, or null when the target has no engine. `workerEntry` null writes no worker.
 */
export async function packageEngine(
  root: string,
  out: string,
  target: string = `${process.platform}-${process.arch}`,
  packages: Readonly<Record<string, string>> = ENGINE_PACKAGES,
  workerEntry: string | null = join(root, ENGINE_WORKER_ENTRY),
): Promise<string | null> {
  const plan = planEngine(root, target, packages);
  if (plan === null) {
    console.log(`speech engine: none for ${target}; nothing packaged`);
    return null;
  }
  if (workerEntry !== null && !existsSync(workerEntry)) throw new Error(`speech engine: the worker entry ${workerEntry} is missing`);
  const folder = join(out, "speech-engine", target);
  const platform = target.split("-")[0]!;
  rmSync(folder, { recursive: true, force: true });
  for (const item of plan.packages) {
    const to = item.name === packages[target]
      ? packagedNativeDirectory(folder, platform, item.name)
      // The worker points Koffi's supported resources lookup at this shallow tree.
      : platform === "win32" && item.name.startsWith("@koromix/koffi-")
        ? join(folder, "native", "koffi")
        : join(folder, "node_modules", ...item.name.split("/"));
    mkdirSync(dirname(to), { recursive: true });
    cpSync(item.dir, to, { recursive: true, dereference: true });
  }
  if (workerEntry !== null) {
    const built = await Bun.build({ entrypoints: [workerEntry], outdir: folder, naming: "worker.js", target: "bun", external: ["transcribe-cpp", "koffi"] });
    if (!built.success) throw new Error(`speech engine: the worker did not build: ${built.logs.map(String).join("; ")}`);
  }
  console.log(`speech engine: ${plan.packages.map((item) => item.name).join(", ")}${workerEntry === null ? "" : ", worker.js"} -> ${folder}`);
  return folder;
}

if (import.meta.main) {
  const [out, target] = process.argv.slice(2);
  if (out === undefined) {
    console.error("usage: bun scripts/PackageEngine.ts <out dir> [<platform>-<arch>]");
    process.exit(2);
  }
  try {
    await packageEngine(resolve(import.meta.dir, ".."), resolve(out), target);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
