import { existsSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

export const APP_FOLDER = "agent-harness-app";

export function viteCacheFolders(root: string = ROOT): string[] {
  const app = join(root, "apps", APP_FOLDER);
  return [join(app, "node_modules", ".vite"), join(app, "node_modules", ".vite-temp"), join(root, "node_modules", ".vite")];
}

export function clearViteCache(root: string = ROOT): { removed: string[]; failed: { folder: string; why: string }[] } {
  const removed: string[] = [];
  const failed: { folder: string; why: string }[] = [];
  for (const folder of viteCacheFolders(root)) {
    if (!existsSync(folder)) {
      continue;
    }
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      removed.push(folder);
    } catch (error) {
      failed.push({ folder, why: error instanceof Error ? error.message : String(error) });
    }
  }
  return { removed, failed };
}

if (import.meta.main) {
  const { removed, failed } = clearViteCache();
  console.log(removed.length === 0 ? "vite cache: nothing to clear" : `vite cache: cleared ${removed.map((folder) => relative(ROOT, folder)).join(", ")}`);
  for (const one of failed) {
    console.warn(`vite cache: could not remove ${relative(ROOT, one.folder)} (is a dev server running?): ${one.why}`);
  }
}
