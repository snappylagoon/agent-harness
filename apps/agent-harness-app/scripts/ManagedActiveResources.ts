import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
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
