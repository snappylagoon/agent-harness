import { realpathSync, cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import { treeDigest } from "./ManagedPreparationCache";

export const ACTIVE_MANAGED_DIRECTORY = "active";

export function stageActiveManagedGeneration(cache: string, descriptor: { readonly directory: string }): void {
  if (!/^[a-f0-9]{64}$/.test(descriptor.directory)) throw new Error("managed_active_generation_refused");

  const root = resolve(cache);
  const source = join(root, descriptor.directory);
  if (!lstatSync(source).isDirectory()) throw new Error("managed_active_generation_refused");

  const active = join(root, ACTIVE_MANAGED_DIRECTORY);
  const install = JSON.stringify(descriptor);
  if (isAlreadyStaged(active, source, descriptor.directory, install)) return;
  const staging = mkdtempSync(join(root, "active-stage-"));
  const replacement = join(staging, ACTIVE_MANAGED_DIRECTORY);
  const previous = join(staging, "previous");
  let keepPrevious = false;
  try {
    cpSync(source, join(replacement, descriptor.directory), {
      recursive: true,
      filter: (file) => {
        const entry = lstatSync(file);
        if (!entry.isFile() && !entry.isDirectory()) throw new Error("managed_active_resource_refused");
        return true;
      },
    });
    writeFileSync(join(replacement, "install.json"), install, { flag: "wx" });

    if (existsSync(active)) {
      renameSync(active, previous);
      keepPrevious = true;
    }
    try {
      renameSync(replacement, active);
    } catch (error) {
      if (keepPrevious && !existsSync(active)) {
        renameSync(previous, active);
        keepPrevious = false;
      }
      throw error;
    }
    keepPrevious = false;
  } finally {
    if (!keepPrevious) rmSync(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

function isAlreadyStaged(active: string, source: string, version: string, install: string): boolean {
  try {
    if (!lstatSync(active).isDirectory() || !lstatSync(join(active, "install.json")).isFile()) return false;
    const entries = readdirSync(active);
    return entries.length === 2 && entries.includes(version)
      && readFileSync(join(active, "install.json"), "utf8") === install
      && lstatSync(join(active, version)).isDirectory()
      && treeDigest(join(active, version)) === treeDigest(source);
  } catch {
    return false;
  }
}

// Tauri copies active resources but leaves old content-addressed directories
// in debug. Keep rollback builds, both published manifests and live processes.
export function pruneManagedGenerations(native: string, running: ReadonlySet<string>): number {
  const root = realpathSync(native);
  const resources = join(root, "resources/managed");
  const deployed = join(root, "target/debug/managed");
  const keep = new Set(running);
  const hash = /^[a-f0-9]{64}$/;
  for (const manifest of [join(resources, ACTIVE_MANAGED_DIRECTORY, "install.json"), join(deployed, "install.json")]) {
    if (!existsSync(manifest)) continue;
    const directory = JSON.parse(readFileSync(manifest, "utf8")).directory;
    if (typeof directory !== "string" || !hash.test(directory)) return 0;
    keep.add(directory);
  }
  let removed = 0;
  const slots = ["driver", "engine", "native-owner", "normal-outer", "speech"]
    .map(name => join(resources, "build-cache", name));
  for (const base of [resources, deployed, ...slots]) {
    if (!existsSync(base) || relative(root, realpathSync(base)) !== relative(root, base)) continue;
    const versions = readdirSync(base).filter(name => hash.test(name)).flatMap(name => {
      const dir = join(base, name);
      const entry = lstatSync(dir);
      if (!entry.isDirectory()) return [];
      const markers = slots.includes(base) ? ["receipt.json", "files"] : ["owner.exe", "runtime/bun.exe"];
      return markers.every(path => existsSync(join(dir, path))) ? [{ dir, name, modified: entry.mtimeMs }] : [];
    }).sort((a, b) => b.modified - a.modified);
    for (const { dir, name } of versions.slice(3)) {
      if (keep.has(name)) continue;
      const child = relative(base, realpathSync(dir));
      if (child !== name) continue;
      try {
        rmSync(dir, { recursive: true });
        removed++;
        if (removed % 10 === 0) console.log("Removed old managed builds", removed);
      } catch {
        console.warn("Could not remove managed build", name);
      }
    }
  }
  return removed;
}
