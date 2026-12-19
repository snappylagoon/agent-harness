import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { APP_FOLDER, clearViteCache, viteCacheFolders } from "../../scripts/ClearViteCache";
import { ROOT } from "./SourceScan";

// The app commands clear Vite's cache before they start (`app:prepare`, docs/APP.md): a stale cache after a merge is a blank window. The script
// must never fail for a cache that is not there.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const root = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "vite-cache-"));
  dirs.push(dir);
  return dir;
};

describe("clearing Vite's cache", () => {
  test("removes the prebundled dependencies and the config's temp folder", () => {
    const dir = root();
    const [cache, temp] = viteCacheFolders(dir);
    mkdirSync(join(cache!, "deps"), { recursive: true });
    writeFileSync(join(cache!, "deps", "react.js"), "x");
    mkdirSync(temp!, { recursive: true });
    const done = clearViteCache(dir);
    expect(done.removed.sort()).toEqual([cache!, temp!].sort());
    expect(done.failed).toEqual([]);
    expect(existsSync(cache!) || existsSync(temp!)).toBe(false);
  });

  test("a cache that is not there is nothing to clear, not an error, and it can be run again", () => {
    const dir = root();
    expect(clearViteCache(dir)).toEqual({ removed: [], failed: [] });
    expect(clearViteCache(dir)).toEqual({ removed: [], failed: [] });
  });

  test("touches nothing but the cache folders", () => {
    const dir = root();
    const [cache] = viteCacheFolders(dir);
    mkdirSync(cache!, { recursive: true });
    const other = join(dir, "apps", APP_FOLDER, "node_modules", "react");
    mkdirSync(other, { recursive: true });
    clearViteCache(dir);
    expect(existsSync(other)).toBe(true);
  });

  test("the app's Vite config sets no cacheDir, so the folders above are where Vite keeps it", () => {
    expect(readFileSync(join(ROOT, "apps", APP_FOLDER, "vite.config.ts"), "utf8")).not.toContain("cacheDir");
  });
});

describe("the commands that start the app prepare it first", () => {
  const scripts = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;

  test("app:dev clears the cache and links the workspace first", () => {
    expect(scripts["preapp:dev"]).toBe("bun run app:prepare");
  });

  // the desktop commands also stop what an earlier run of the checkout left (a running sidecar blocks the Tauri build), after the same preparation
  test.each(["app:desktop", "app:desktop:watch", "app:desktop:build", "app:desktop:local:build"])("%s prepares the app, then stops what an earlier run left", (name) => {
    expect(scripts[`pre${name}`]).toBe("bun run app:prepare:desktop");
    expect(scripts["app:prepare:desktop"]).toBe("bun run app:prepare && bun scripts/StopStaleDesktop.ts");
  });

  test.each(["app:build", "app:preview", "app:sidecar", "typecheck"])("%s checks the workspace links first", (name) => {
    expect(scripts[`pre${name}`]).toContain("EnsureWorkspace");
  });

  test("app:prepare does both", () => {
    expect(scripts["app:prepare"]).toContain("EnsureWorkspace");
    expect(scripts["app:prepare"]).toContain("ClearViteCache");
  });
});
