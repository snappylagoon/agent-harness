// `bun run app:prepare` (the pre-hook of `app:dev`, `app:desktop` and `app:desktop:build`): clear Vite's cache before the app starts.
//
//   bun scripts/ClearViteCache.ts
//
// Why: Vite keeps its prebundled dependencies in `node_modules/.vite` and reuses them while the lockfile is the same. After a merge or a branch switch
// that adds a component or a dependency the chunks behind that cache are renamed, and a window that mixes old and new chunks has two copies of
// React: a blank window (see the comment on `server` in apps/agent-harness-app/vite.config.ts). A cache that is not there is not a problem: this
// never fails for it (a hand-typed `Remove-Item` does), and a folder it cannot remove (a dev server still has it open) is said, not fatal.
import { existsSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

/** The app's folder under `apps/`. */
export const APP_FOLDER = "agent-harness-app";

/** Where Vite puts its cache for the app: `node_modules/.vite` of the app's package (the default: the config sets no `cacheDir`), its temp folder, and the root's. */
export function viteCacheFolders(root: string = ROOT): string[] {
  const app = join(root, "apps", APP_FOLDER);
  return [join(app, "node_modules", ".vite"), join(app, "node_modules", ".vite-temp"), join(root, "node_modules", ".vite")];
}

/** Remove them. Returns what was removed, and what could not be (with why). */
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
