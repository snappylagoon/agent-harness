import { cpSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { ENGINE_TARGETS, WINDOWS_ENGINE_LIBRARY, packagedNativeDirectory } from "../packages/host/src/speech/Catalogue";

export const ENGINE_PACKAGES: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(ENGINE_TARGETS).map(([key, target]) => [key, target.package]));

export type EnginePackage = { readonly name: string; readonly dir: string };
export type EnginePlan = { readonly target: string; readonly packages: readonly EnginePackage[] };

const nativeFile = (name: string, platform: string, target: string): string | null => {
  if (name.startsWith("@transcribe-cpp/")) return platform === "darwin" ? "libtranscribe.dylib" : platform === "win32" ? WINDOWS_ENGINE_LIBRARY : "libtranscribe.so";
  if (name.startsWith("@koromix/koffi-")) return join(target.replace("-", "_"), "koffi.node");
  return null;
};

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

export const ENGINE_WORKER_ENTRY = "packages/host/src/speech/EngineWorker.ts";

export async function packageEngine(
  root: string,
  out: string,
  target: string = `${process.platform}-${process.arch}`,
  packages: Readonly<Record<string, string>> = ENGINE_PACKAGES,
  workerEntry: string | null = join(root, ENGINE_WORKER_ENTRY),
  recordInputs?: (paths: readonly string[] | null) => void,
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
      : platform === "win32" && item.name.startsWith("@koromix/koffi-")
        ? join(folder, "native", "koffi")
        : join(folder, "node_modules", ...item.name.split("/"));
    mkdirSync(dirname(to), { recursive: true });
    cpSync(item.dir, to, { recursive: true, dereference: true });
  }
  if (workerEntry !== null) {
    const built = await Bun.build({ entrypoints: [workerEntry], outdir: folder, naming: "worker.js", target: "bun", external: ["transcribe-cpp", "koffi"], ...(recordInputs === undefined ? {} : { metafile: true }) });
    if (!built.success) throw new Error(`speech engine: the worker did not build: ${built.logs.map(String).join("; ")}`);
    const inputs = (built as Bun.BuildOutput & { metafile?: { inputs?: Record<string, unknown> } }).metafile?.inputs;
    recordInputs?.(inputs === undefined ? null : Object.keys(inputs));
  }
  console.log(`speech engine: ${plan.packages.map((item) => item.name).join(", ")}${workerEntry === null ? "" : ", worker.js"} -> ${folder}`);
  return folder;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "--plan") {
    try {
      const target = args[1] ?? `${process.platform}-${process.arch}`;
      console.log(JSON.stringify({ plan: planEngine(resolve(import.meta.dir, ".."), target), workerEntry: ENGINE_WORKER_ENTRY }));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  } else {
    let recordInputs: ((paths: readonly string[] | null) => void) | undefined;
    const recordAt = args.indexOf("--record-inputs");
    if (recordAt >= 0) {
      const file = args[recordAt + 1];
      if (file === undefined) {
        console.error("usage: bun scripts/PackageEngine.ts <out dir> [<platform>-<arch>] [--record-inputs <file>]");
        process.exit(2);
      }
      args.splice(recordAt, 2);
      recordInputs = (paths) => writeFileSync(resolve(file), JSON.stringify(paths));
    }
    const [out, target] = args;
    if (out === undefined) {
      console.error("usage: bun scripts/PackageEngine.ts <out dir> [<platform>-<arch>]");
      process.exit(2);
    }
    try {
      await packageEngine(resolve(import.meta.dir, ".."), resolve(out), target, undefined, undefined, recordInputs);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  }
}
