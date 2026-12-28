import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";

import { isPluginFolder, isPublic, pluginFolders, scanTracked, trackedFiles } from "./Imports";
import { ratchetProblems } from "./Ratchet";
import { ROOT } from "./SourceScan";


const SCAN_TIMEOUT_MS = 60_000;
const PLUGIN_PREFIX = "plugin-";
const plugins = pluginFolders();
const folderPath = (folder: string, file: string): string => join(ROOT, "packages", folder, file);

const RELATIVE = /(?:\bfrom\s*|\bimport\s*\(?\s*)(["'])(\.{1,2}(?:\/[^"']*)?)\1/g;

export function relativeEscapes(file: string, text: string): string[] {
  const root = /^packages\/[^/]+/.exec(file)![0];
  return [...text.matchAll(RELATIVE)]
    .map((match) => match[2]!)
    .filter((specifier) => {
      const resolved = posix.normalize(posix.join(dirname(file), specifier));
      return resolved !== root && !resolved.startsWith(`${root}/`);
    });
}

describe("the plugin folders are repo-shaped", () => {
  test("there are plugin folders to check", () => {
    expect(plugins.length).toBeGreaterThan(0);
  });

  test("plugin-sdk and plugin-lint are the SDK, not plugins: the plugin folder detection excludes them", () => {
    expect(isPluginFolder("plugin-sdk")).toBe(false);
    expect(isPluginFolder("plugin-lint")).toBe(false);
    expect(isPluginFolder("plugin-clock")).toBe(true);
    expect(isPluginFolder("core")).toBe(false);
    expect(isPluginFolder("ui-sdk")).toBe(false);
    expect(pluginFolders()).not.toContain("plugin-sdk");
    expect(pluginFolders()).not.toContain("plugin-lint");
  });

  test.each(plugins)("%s has a README.md", (folder) => {
    expect(existsSync(folderPath(folder, "README.md"))).toBe(true);
  });

  test("the folders without a plugin.json only shrink", () => {
    const found = Object.fromEntries(plugins.filter((folder) => !existsSync(folderPath(folder, "plugin.json"))).map((folder) => [`packages/${folder}`, 1]));
    expect(ratchetProblems("pluginJson", found)).toEqual([]);
  });

  const withManifest = plugins.filter((folder) => existsSync(folderPath(folder, "plugin.json")));

  test.each(withManifest)("%s: plugin.json parses and its id is the folder name", (folder) => {
    const manifest = JSON.parse(readFileSync(folderPath(folder, "plugin.json"), "utf8")) as Record<string, unknown>;
    expect(manifest.id).toBe(folder.slice(PLUGIN_PREFIX.length));
  });

  test.each(withManifest.flatMap((folder) => (["kind", "trust"] as const).map((key) => [folder, key] as const)))(
    "%s: plugin.json has no %s key (a plugin never sets its own trust or kind)",
    (folder, key) => {
      const manifest = JSON.parse(readFileSync(folderPath(folder, "plugin.json"), "utf8")) as Record<string, unknown>;
      expect(key in manifest).toBe(false);
    },
  );
});

describe("the plugin folders are self-contained", () => {
  test("the relative-escape detector", () => {
    const cases: readonly (readonly [label: string, file: string, text: string, escapes: string[]])[] = [
      ["a sibling stays inside", "packages/plugin-x/src/A.ts", 'import { a } from "./B";', []],
      ["one level up from src stays inside", "packages/plugin-x/src/A.ts", 'import { a } from "../x";', []],
      ["two levels up from src escapes", "packages/plugin-x/src/A.ts", 'import { a } from "../../kernel/src/x";', ["../../kernel/src/x"]],
      ["an export-from escapes", "packages/plugin-x/src/A.ts", 'export * from "../../core/src/y";', ["../../core/src/y"]],
      ["a dynamic import escapes", "packages/plugin-x/src/a/B.ts", 'await import("../../../core/z");', ["../../../core/z"]],
      ["a package specifier is not relative", "packages/plugin-x/src/A.ts", 'import { a } from "@agent-harness/core";', []],
    ];
    for (const [label, file, text, escapes] of cases) {
      expect({ label, found: relativeEscapes(file, text) }).toEqual({ label, found: escapes });
    }
  });

  test("no relative path leaves its plugin folder; the files that do only shrink", () => {
    const found: Record<string, number> = {};
    for (const file of trackedFiles(plugins.map((folder) => `packages/${folder}/`), [".ts", ".tsx"])) {
      if (!existsSync(join(ROOT, file))) {
        continue;
      }
      const count = relativeEscapes(file, readFileSync(join(ROOT, file), "utf8")).length;
      if (count > 0) {
        found[file] = count;
      }
    }
    expect(ratchetProblems("pluginRelativeEscape", found)).toEqual([]);
  }, SCAN_TIMEOUT_MS);

  test("deep imports from a plugin into another package only shrink, per pair", () => {
    const found: Record<string, number> = {};
    for (const ref of scanTracked(["packages"])) {
      const from = /^packages\/([^/]+)\//.exec(ref.file)?.[1];
      if (from !== undefined && isPluginFolder(from) && from !== ref.target.pkg && !isPublic(ref.target)) {
        const pair = `${from}->${ref.target.pkg}`;
        found[pair] = (found[pair] ?? 0) + 1;
      }
    }
    expect(ratchetProblems("pluginDeepImport", found)).toEqual([]);
  }, SCAN_TIMEOUT_MS);
});
