import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";

import { isPluginFolder, isPublic, packageDir, pluginFolders, scanTracked, trackedFiles, workspaceOfFile } from "./Imports";
import { ratchetProblems } from "./Ratchet";
import { ROOT } from "./SourceScan";


const SCAN_TIMEOUT_MS = 60_000;
const PLUGIN_PREFIX = "plugin-";
const plugins = pluginFolders();
const folderPath = (folder: string, file: string): string => join(packageDir(folder), file);
const folderRelative = (folder: string): string => relative(ROOT, packageDir(folder)).replaceAll("\\", "/");
const pluginPrefixes = (): string[] => plugins.map((folder) => `${folderRelative(folder)}/`);

const RELATIVE = /(?:\bfrom\s*|\bimport\s*\(?\s*)(["'])(\.{1,2}(?:\/[^"']*)?)\1/g;

const workspaceRootOf = (file: string): string => {
  const owner = workspaceOfFile(file);
  if (owner !== undefined) {
    return folderRelative(owner);
  }
  const root = /^(?:packages|plugins)\/[^/]+/.exec(file)?.[0];
  if (root === undefined) {
    throw new Error(`not a workspace source path: ${file}`);
  }
  return root;
};

export function relativeEscapes(file: string, text: string): string[] {
  const root = workspaceRootOf(file);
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

  test("every plugin resolves to its workspace package in either layout, including a moved Clock", () => {
    for (const folder of plugins) {
      const manifest = JSON.parse(readFileSync(folderPath(folder, "package.json"), "utf8")) as { name?: unknown };
      expect({ folder, name: manifest.name }).toEqual({ folder, name: `@agent-harness/${folder}` });
      expect(workspaceOfFile(`${folderRelative(folder)}/src/index.ts`)).toBe(folder);
    }
    expect(plugins).toContain("plugin-clock");
    expect(["packages/plugin-clock", "plugins/clock"]).toContain(folderRelative("plugin-clock"));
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
    const found = Object.fromEntries(plugins.filter((folder) => !existsSync(folderPath(folder, "plugin.json"))).map((folder) => [folderRelative(folder), 1]));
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
      ["a consolidated-layout sibling stays inside", "plugins/clock/src/A.ts", 'import { a } from "./B";', []],
      ["one level up from a consolidated plugin src stays inside", "plugins/clock/src/A.ts", 'import { a } from "../clock";', []],
      ["two levels up from a consolidated plugin src escapes", "plugins/clock/src/A.ts", 'import { a } from "../../data/src/x";', ["../../data/src/x"]],
      ["a consolidated dynamic import escapes", "plugins/clock/src/a/B.ts", 'await import("../../../core/z");', ["../../../core/z"]],
    ];
    for (const [label, file, text, escapes] of cases) {
      expect({ label, found: relativeEscapes(file, text) }).toEqual({ label, found: escapes });
    }
  });

  test("no relative path leaves its plugin folder; the files that do only shrink", () => {
    const found: Record<string, number> = {};
    for (const file of trackedFiles(pluginPrefixes(), [".ts", ".tsx"])) {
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
    for (const ref of scanTracked(["packages", "plugins"])) {
      const from = workspaceOfFile(ref.file);
      if (from !== undefined && isPluginFolder(from) && from !== ref.target.pkg && !isPublic(ref.target)) {
        const pair = `${from}->${ref.target.pkg}`;
        found[pair] = (found[pair] ?? 0) + 1;
      }
    }
    expect(ratchetProblems("pluginDeepImport", found)).toEqual([]);
  }, SCAN_TIMEOUT_MS);
});
