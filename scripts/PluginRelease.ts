
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

import { MANIFEST_FILE, loadPluginManifest, type PluginManifest } from "@agent-harness/kernel";

export const RELEASE_ENTRY = "index.js";
export const RELEASE_STYLES = "styles.css";
export const DEFAULT_OUT = "dist/plugins";
export const DEFAULT_TIMEOUT_SECONDS = 120;
const FALLBACK_ENTRY = "src/index.ts";

export type ReleaseOptions = { readonly folder: string; readonly out: string; readonly dryRun: boolean; readonly timeoutSeconds: number };

export type ReleaseAsset = { readonly target: string; readonly source?: string; readonly kind: "manifest" | "entry" | "styles" };

export type ReleaseEntry = { readonly key: string; readonly source: string; readonly outFile: string };

export type ReleasePlan = {
  readonly id: string;
  readonly manifest: PluginManifest;
  readonly entrySource: string;
  readonly entries: readonly ReleaseEntry[];
  readonly assets: readonly ReleaseAsset[];
};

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

function packageExports(folder: string): Readonly<Record<string, unknown>> {
  const file = join(folder, "package.json");
  if (!existsSync(file)) {
    return {};
  }
  const pkg = JSON.parse(readFileSync(file, "utf8")) as { exports?: unknown };
  return typeof pkg.exports === "object" && pkg.exports !== null && !Array.isArray(pkg.exports)
    ? (pkg.exports as Record<string, unknown>)
    : {};
}

function exportSource(folder: string, value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const candidates = ["repo", "types", "default", "import", "require", "bun"]
    .flatMap((condition) => (typeof record[condition] === "string" ? [record[condition] as string] : []));
  return candidates.find((candidate) => existsSync(resolve(folder, candidate))) ?? candidates[0];
}

export function entryOf(folder: string, manifest: PluginManifest): string {
  return manifest.entry ?? exportSource(folder, packageExports(folder)["."]) ?? FALLBACK_ENTRY;
}

export function stylesOf(folder: string): string | undefined {
  for (const candidate of [RELEASE_STYLES, join("src", RELEASE_STYLES)]) {
    if (existsSync(join(folder, candidate))) {
      return candidate;
    }
  }
  return undefined;
}

export function releaseManifest(folder: string): PluginManifest {
  const loaded = loadPluginManifest(folder);
  if (!loaded.ok) {
    throw new Error(`manifest of ${folder}: ${loaded.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  }
  const entries = loaded.manifest.entries;
  if (entries !== undefined && Object.keys(entries).length > 0) {
    if (loaded.manifest.entry !== undefined) {
      throw new Error(`manifest of ${folder}: declare either "entry" or "entries", not both`);
    }
    return { ...loaded.manifest };
  }
  return { ...loaded.manifest, entry: RELEASE_ENTRY };
}

function resolveReleaseEntry(
  folder: string,
  key: string,
  outFile: string,
  exports: Readonly<Record<string, unknown>>,
  label: string,
): ReleaseEntry {
  const exportKey = `./${key}`;
  if (!Object.hasOwn(exports, exportKey)) {
    throw new Error(`${label} "${key}" needs a package export "${exportKey}"`);
  }
  const source = exportSource(folder, exports[exportKey]);
  if (source === undefined) {
    throw new Error(`${label} "${key}" export "${exportKey}" has no source target`);
  }
  if (!existsSync(resolve(folder, source))) {
    throw new Error(`${label} "${key}" source "${source}" does not exist`);
  }
  return { key, source, outFile };
}

function releaseEntries(
  folder: string,
  manifest: PluginManifest,
  exports: Readonly<Record<string, unknown>>,
  rootSource: string,
): ReleaseEntry[] {
  const nameOf = (key: string): string => key.replaceAll("/", "-");
  const slotOf = (key: string): "manifest" | "package" =>
    Object.hasOwn(manifest.entries ?? {}, key) ? "manifest" : "package";
  const requested = new Map<string, ReleaseEntry>();
  for (const key of Object.keys(manifest.entries ?? {})) {
    requested.set(key, resolveReleaseEntry(folder, key, `${nameOf(key)}.js`, exports, "manifest entry"));
  }
  for (const exportKey of Object.keys(exports)) {
    if (exportKey === "." || exportKey.includes("*") || !exportKey.startsWith("./")) {
      continue;
    }
    const key = exportKey.slice(2);
    if (!requested.has(key)) requested.set(key, resolveReleaseEntry(folder, key, `${nameOf(key)}.js`, exports, "package entry"));
  }
  const rootExact = resolve(folder, rootSource);
  const isRootExport = (entry: ReleaseEntry): boolean =>
    resolve(folder, entry.source) === rootExact && slotOf(entry.key) === "package" && entry.key === "index";

  // Collisions count distinct files only when their published names fold together.
  // The source path itself is compared exactly, so case-sensitive file systems keep distinct sources.
  const exact = [...requested.values()];
  const colliding = new Set<string>();
  for (const entry of exact) {
    if (isRootExport(entry)) continue;
    const group = exact.filter((other) =>
      other !== entry
      && other.outFile.toLowerCase() === entry.outFile.toLowerCase()
      && resolve(folder, other.source) !== resolve(folder, entry.source));
    if (group.length > 0) {
      colliding.add(entry.key);
      for (const other of group) colliding.add(other.key);
    }
  }
  // Reserve every regular name (and the root entry) before generating a suffix.
  const taken = new Set<string>([RELEASE_ENTRY.toLowerCase()]);
  const chosen = new Map<string, string>();
  for (const entry of exact) {
    if (isRootExport(entry)) continue;
    if (!colliding.has(entry.key)) taken.add(entry.outFile.toLowerCase());
  }
  for (const entry of exact) {
    if (isRootExport(entry)) continue;
    if (!colliding.has(entry.key)) {
      chosen.set(entry.key, entry.outFile);
      continue;
    }
    const base = nameOf(entry.key);
    const qualifier = slotOf(entry.key) === "package" ? "export" : "entry";
    let outFile = `${base}.${qualifier}.js`;
    let suffix = 1;
    while (taken.has(outFile.toLowerCase())) {
      suffix += 1;
      outFile = `${base}.${qualifier}-${suffix}.js`;
    }
    taken.add(outFile.toLowerCase());
    chosen.set(entry.key, outFile);
  }
  return exact.flatMap((entry) => (isRootExport(entry) ? [] : [{ ...entry, outFile: chosen.get(entry.key) ?? entry.outFile }]));
}

export function releaseLayout(folder: string): ReleasePlan {
  const loaded = loadPluginManifest(folder);
  if (!loaded.ok) {
    throw new Error(`manifest of ${folder}: ${loaded.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  }
  const exports = packageExports(folder);
  const entrySource = loaded.manifest.entry ?? exportSource(folder, exports["."]) ?? FALLBACK_ENTRY;
  const manifest = releaseManifest(folder);
  const entries = releaseEntries(folder, manifest, exports, entrySource);
  const manifestSource = join(folder, MANIFEST_FILE);
  const styles = stylesOf(folder);
  const assets: ReleaseAsset[] = [
    { target: MANIFEST_FILE, kind: "manifest", ...(existsSync(manifestSource) ? { source: manifestSource } : {}) },
    { target: RELEASE_ENTRY, kind: "entry", source: join(folder, entrySource) },
    ...entries.map((entry): ReleaseAsset => ({ target: entry.outFile, kind: "entry", source: join(folder, entry.source) })),
    ...(styles === undefined ? [] : [{ target: RELEASE_STYLES, kind: "styles" as const, source: join(folder, styles) }]),
  ];
  return { id: manifest.id, manifest, entrySource, entries, assets };
}

export function releaseAssets(folder: string): string[] {
  return releaseLayout(folder).assets.map((asset) => asset.target);
}

export const hashBytes = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");

export const hashFile = (file: string): string => hashBytes(readFileSync(file));

export function manifestText(manifest: PluginManifest): string {
  const { minHostVersion, ...rest } = manifest;
  const wire: Record<string, unknown> = { ...rest };
  if (minHostVersion !== undefined) {
    wire.min_host_version = minHostVersion;
  }
  return `${JSON.stringify(wire, null, 2)}\n`;
}

async function bundleEntries(entries: readonly { readonly target: string; readonly source: string }[]): Promise<ReadonlyMap<string, string>> {
  if (entries.length === 0) return new Map();
  const buildDir = mkdtempSync(join(tmpdir(), "plugin-release-build-"));
  try {
    const byBase = new Map<string, { source: string; targets: string[] }>();
    for (const entry of entries) {
      const source = resolve(entry.source);
      const base = basename(source).replace(/\.[^.]+$/, "");
      const existing = byBase.get(base);
      if (existing !== undefined && existing.source !== source) {
        throw new Error(`release entries share source basename "${base}": "${existing.source}" and "${source}"`);
      }
      if (existing !== undefined) {
        if (!existing.targets.includes(entry.target)) existing.targets.push(entry.target);
      } else {
        byBase.set(base, { source, targets: [entry.target] });
      }
    }
    const entrypoints = [...new Set([...byBase.values()].map((entry) => entry.source))];
    const result = await Bun.build({
      entrypoints,
      outdir: buildDir,
      target: "bun",
      external: ["@agent-harness/*", "react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
      format: "esm",
      splitting: entrypoints.length > 1,
      naming: { entry: "[name].[ext]", chunk: "chunks/[name]-[hash].[ext]" },
    });
    if (!result.success || result.outputs.length === 0) {
      throw new Error(`bundle of ${entries.map((entry) => relative(process.cwd(), entry.source) || ".").join(", ")} failed: ${result.logs.map((log) => log.message).join("; ")}`);
    }
    const outputs = new Map<string, string>();
    for (const output of result.outputs) {
      const rel = relative(buildDir, output.path).replaceAll("\\", "/");
      const text = await output.text();
      if (output.kind === "entry-point") {
        const base = rel.replace(/^.*\//, "").replace(/\.[^.]+$/, "");
        const entry = byBase.get(base);
        if (entry === undefined) throw new Error(`bundle produced an unexpected entry point ${rel}`);
        for (const target of entry.targets) outputs.set(target, text);
      } else {
        outputs.set(rel, text);
      }
    }
    return outputs;
  } finally {
    rmSync(buildDir, { recursive: true, force: true });
  }
}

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

  const entryAssets = plan.assets.filter((asset) => asset.kind === "entry");
  const bundled = await bundleEntries(entryAssets.map((asset) => ({ target: asset.target, source: asset.source! })));
  mkdirSync(releaseDir, { recursive: true });
  for (const asset of plan.assets) {
    const target = join(releaseDir, asset.target);
    stamp(`write ${asset.target}`);
    if (asset.kind === "entry") {
      const text = bundled.get(asset.target);
      if (text === undefined) throw new Error(`bundle produced no output for ${asset.target}`);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    } else if (asset.kind === "manifest") {
      writeFileSync(target, manifestText(plan.manifest));
    } else {
      copyFileSync(asset.source!, target);
    }
    log(`${hashFile(target)}  ${asset.target}`);
  }
  for (const [name, text] of bundled) {
    if (entryAssets.some((asset) => asset.target === name)) continue;
    stamp(`write ${name}`);
    const target = join(releaseDir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
    log(`${hashFile(target)}  ${name}`);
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
