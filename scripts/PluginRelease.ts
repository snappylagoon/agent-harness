// Build the release folder of a core plugin (the layout a plugin repo would publish):
//
//   bun scripts/PluginRelease.ts <package-folder> [--out <dir>] [--dry-run] [--timeout <seconds>]
//
// Release layout: <out>/<id>/plugin.json (entry = index.js), <out>/<id>/index.js (the bundled entry, `@agent-harness/*` external)
// and, when the folder has one, <out>/<id>/styles.css. The script reads the folder's plugin.json when it exists; without one it
// derives the manifest from package.json (the loader fallback). It never touches the network and never writes outside the out dir.

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { MANIFEST_FILE, loadPluginManifest, type PluginManifest } from "@agent-harness/kernel";

export const RELEASE_ENTRY = "index.js";
export const RELEASE_STYLES = "styles.css";
export const DEFAULT_OUT = "dist/plugins";
export const DEFAULT_TIMEOUT_SECONDS = 120;
const FALLBACK_ENTRY = "src/index.ts";

export type ReleaseOptions = { readonly folder: string; readonly out: string; readonly dryRun: boolean; readonly timeoutSeconds: number };

/** One file of a release: where it comes from (`source`, absent for a derived manifest) and where it goes (`target`, relative to the release folder). */
export type ReleaseAsset = { readonly target: string; readonly source?: string; readonly kind: "manifest" | "entry" | "styles" };

export type ReleasePlan = { readonly id: string; readonly manifest: PluginManifest; readonly entrySource: string; readonly assets: readonly ReleaseAsset[] };

/** Parse `<folder> [--out dir] [--dry-run] [--timeout seconds]`. */
export function parseArgs(argv: readonly string[]): ReleaseOptions {
  let folder: string | undefined;
  let out = DEFAULT_OUT;
  let dryRun = false;
  let timeoutSeconds = DEFAULT_TIMEOUT_SECONDS;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--out" || arg === "--timeout") {
      const value = argv[++i];
      if (value === undefined) {
        throw new Error(`${arg} needs a value`);
      }
      if (arg === "--out") {
        out = value;
      } else {
        timeoutSeconds = Number(value);
        if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
          throw new Error("--timeout must be a positive number of seconds");
        }
      }
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown flag ${arg}`);
    } else if (folder === undefined) {
      folder = arg;
    } else {
      throw new Error(`unexpected argument ${arg}`);
    }
  }
  if (folder === undefined) {
    throw new Error("usage: bun scripts/PluginRelease.ts <package-folder> [--out <dir>] [--dry-run] [--timeout <seconds>]");
  }
  return { folder, out, dryRun, timeoutSeconds };
}

/** The `exports["."]` target of a package, or undefined. */
function exportsRoot(folder: string): string | undefined {
  const file = join(folder, "package.json");
  if (!existsSync(file)) {
    return undefined;
  }
  const pkg = JSON.parse(readFileSync(file, "utf8")) as { exports?: unknown };
  const root = typeof pkg.exports === "object" && pkg.exports !== null ? (pkg.exports as Record<string, unknown>)["."] : undefined;
  return typeof root === "string" ? root : undefined;
}

/** The entry source (relative to the folder): the manifest `entry`, else the package `exports["."]` target, else `src/index.ts`. */
export function entryOf(folder: string, manifest: PluginManifest): string {
  return manifest.entry ?? exportsRoot(folder) ?? FALLBACK_ENTRY;
}

/** `styles.css` in the folder root, else in `src/`; undefined when there is none. */
export function stylesOf(folder: string): string | undefined {
  for (const candidate of [RELEASE_STYLES, join("src", RELEASE_STYLES)]) {
    if (existsSync(join(folder, candidate))) {
      return candidate;
    }
  }
  return undefined;
}

/** The manifest the release carries: the folder's own (or the derived one) with `entry` set to the release entry. */
export function releaseManifest(folder: string): PluginManifest {
  const loaded = loadPluginManifest(folder);
  if (!loaded.ok) {
    throw new Error(`manifest of ${folder}: ${loaded.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  }
  return { ...loaded.manifest, entry: RELEASE_ENTRY };
}

/** The release layout of a folder: the files a release holds. Pure (reads the folder, writes nothing). */
export function releaseLayout(folder: string): ReleasePlan {
  const loaded = loadPluginManifest(folder);
  if (!loaded.ok) {
    throw new Error(`manifest of ${folder}: ${loaded.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  }
  const entrySource = entryOf(folder, loaded.manifest);
  const manifest = releaseManifest(folder);
  const manifestSource = join(folder, MANIFEST_FILE);
  const styles = stylesOf(folder);
  const assets: ReleaseAsset[] = [
    { target: MANIFEST_FILE, kind: "manifest", ...(existsSync(manifestSource) ? { source: manifestSource } : {}) },
    { target: RELEASE_ENTRY, kind: "entry", source: join(folder, entrySource) },
    ...(styles === undefined ? [] : [{ target: RELEASE_STYLES, kind: "styles" as const, source: join(folder, styles) }]),
  ];
  return { id: manifest.id, manifest, entrySource, assets };
}

/** The release files of a folder: the target names, in layout order. */
export function releaseAssets(folder: string): string[] {
  return releaseLayout(folder).assets.map((asset) => asset.target);
}

export const hashBytes = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");

export const hashFile = (file: string): string => hashBytes(readFileSync(file));

/** The manifest file text: snake_case wire keys, as `parsePluginManifest` reads them. */
export function manifestText(manifest: PluginManifest): string {
  const { minHostVersion, ...rest } = manifest;
  const wire: Record<string, unknown> = { ...rest };
  if (minHostVersion !== undefined) {
    wire.min_host_version = minHostVersion;
  }
  return `${JSON.stringify(wire, null, 2)}\n`;
}

async function bundleEntry(entry: string): Promise<string> {
  const result = await Bun.build({ entrypoints: [entry], target: "bun", external: ["@agent-harness/*"], format: "esm" });
  if (!result.success || result.outputs.length === 0) {
    throw new Error(`bundle of ${entry} failed: ${result.logs.map((log) => log.message).join("; ")}`);
  }
  return await result.outputs[0]!.text();
}

/** Run a release. `log` receives each progress and hash line. */
export async function runRelease(options: ReleaseOptions, log: (line: string) => void = console.log): Promise<void> {
  const started = Date.now();
  const stamp = (step: string): void => log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${step}`);
  const folder = resolve(options.folder);
  stamp(`read manifest of ${options.folder}`);
  const plan = releaseLayout(folder);
  const releaseDir = resolve(options.out, plan.id);
  stamp(`release ${plan.id} -> ${relative(process.cwd(), releaseDir) || "."}`);

  if (options.dryRun) {
    for (const asset of plan.assets) {
      const hash = asset.source !== undefined && existsSync(asset.source) ? hashFile(asset.source) : "(derived)";
      log(`would write ${asset.target}${asset.source === undefined ? "" : ` from ${relative(folder, asset.source)}`}`);
      log(`${hash}  ${asset.target}`);
    }
    stamp("dry run: nothing written");
    return;
  }

  mkdirSync(releaseDir, { recursive: true });
  for (const asset of plan.assets) {
    const target = join(releaseDir, asset.target);
    stamp(`write ${asset.target}`);
    if (asset.kind === "entry") {
      writeFileSync(target, await bundleEntry(asset.source!));
    } else if (asset.kind === "manifest") {
      writeFileSync(target, manifestText(plan.manifest));
    } else {
      copyFileSync(asset.source!, target);
    }
    log(`${hashFile(target)}  ${asset.target}`);
  }
  stamp("done");
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  let step = "release";
  const timer = setTimeout(() => {
    console.error(`STALE: ${step}`);
    process.exit(1);
  }, options.timeoutSeconds * 1000);
  try {
    await runRelease(options, (line) => {
      step = line;
      console.log(line);
    });
  } finally {
    clearTimeout(timer);
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
