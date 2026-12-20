import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export const fileDigest = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");
export const buildKey = (inputs: unknown): string => createHash("sha256").update(JSON.stringify(inputs)).digest("hex");

export function treeDigest(root: string, include: (name: string) => boolean = () => true): string {
  const files: [string, string][] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1)) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) {
        if (include(entry.name)) files.push([relative(root, file), fileDigest(file)]);
      } else {
        throw new Error("managed_cache_unsupported_file");
      }
    }
  };
  visit(root);
  return buildKey(files);
}

type Inputs = readonly (readonly [string, string])[];
type Receipt = { readonly files: string; readonly inputs: Inputs };

function inputSnapshot(workspace: string, paths: readonly string[], unchangedSince = Infinity): Inputs {
  const files = [...new Set(paths.map(path => resolve(workspace, path)))].sort();
  return files.map(file => {
    const local = relative(workspace, file);
    if (local === "" || local === ".." || local.startsWith(".." + sep) || isAbsolute(local)) {
      throw new Error("managed_cache_input_refused");
    }
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.mtimeMs > unchangedSince || stat.ctimeMs > unchangedSince) {
      throw new Error("managed_cache_input_changed");
    }
    return [local, fileDigest(file)];
  });
}

function reusable(workspace: string, entry: string): boolean {
  try {
    const file = join(entry, "receipt.json");
    const payload = join(entry, "files");
    if (!lstatSync(entry).isDirectory() || !lstatSync(payload).isDirectory() || !lstatSync(file).isFile()) return false;
    const receipt = JSON.parse(readFileSync(file, "utf8")) as Receipt;
    return receipt.files === treeDigest(payload)
      && JSON.stringify(receipt.inputs) === JSON.stringify(inputSnapshot(workspace, receipt.inputs.map(([path]) => path)));
  } catch {
    return false;
  }
}

export type ManagedCacheResult = "hit" | "built" | "uncached";

export class ManagedPreparationCache {
  constructor(private readonly workspace: string, private readonly root: string) {}

  async stage(
    name: string,
    key: unknown,
    destination: string,
    produce: (output: string) => Promise<readonly string[] | null>,
  ): Promise<ManagedCacheResult> {
    if (!/^[a-z-]+$/.test(name)) throw new Error("managed_cache_name_refused");
    const slot = join(this.root, name);
    mkdirSync(slot, { recursive: true });
    const entry = join(slot, buildKey([1, key]));
    if (reusable(this.workspace, entry)) {
      cpSync(join(entry, "files"), destination, { recursive: true });
      return "hit";
    }

    const scratch = mkdtempSync(join(slot, "stage-"));
    const replacement = join(scratch, "replacement");
    const files = join(replacement, "files");
    mkdirSync(files, { recursive: true });
    try {
      const started = Date.now();
      const paths = await produce(files);
      cpSync(files, destination, { recursive: true });
      if (paths === null) return "uncached";
      try {
        const receipt = { files: treeDigest(files), inputs: inputSnapshot(this.workspace, paths, started) };
        writeFileSync(join(replacement, "receipt.json"), JSON.stringify(receipt), { flag: "wx" });
        if (existsSync(entry)) renameSync(entry, join(scratch, "obsolete"));
        renameSync(replacement, entry);
      } catch {
        return "uncached";
      }
      return "built";
    } finally {
      rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }
}
