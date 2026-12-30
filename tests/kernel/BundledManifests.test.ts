import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { BUNDLED_MODULES } from "../../apps/agent-harness-api/src/Modules.ts";
import { DESCRIPTION_MAX, idFromPackageName, loadPluginManifest, parsePluginManifest, selectPluginEntry } from "@agent-harness/kernel";
import { packageDir, pluginFolders } from "../guards/Imports";
import { ROOT } from "../guards/SourceScan";

const folders = pluginFolders();
const packageJson = (folder: string): { name: string; version: string } => JSON.parse(readFileSync(join(packageDir(folder), "package.json"), "utf8"));
const manifestOf = (folder: string) => {
  const loaded = loadPluginManifest(packageDir(folder));
  if (!loaded.ok) throw new Error(`plugin ${folder} manifest did not load: ${loaded.errors.map((error) => error.message).join("; ")}`);
  return loaded;
};

const SINGLE_PLUGIN_IDS: ReadonlyArray<readonly [string, string]> = [
  ["plugin-auth", "auth"],
  ["plugin-code-graph", "code-graph"],
  ["plugin-council", "council"],
  ["plugin-data", "data"],
  ["plugin-issue-gate", "issue-gate"],
  ["plugin-task-board", "task-board"],
  ["plugin-script-tools", "script-tools"],
  ["plugin-browser-tools", "browser-tools"],
  ["plugin-storage", "storage"],
  ["plugin-secrets", "secrets"],
];

describe("bundled plugin manifests", () => {
  test("the plugin packages are found across the workspace roots", () => {
    expect(folders.length).toBe(33);
  });

  test("covers the relocated Clock and every legacy plugin without pinning their root", () => {
    expect(folders).toContain("plugin-clock");
    expect(relative(ROOT, packageDir("plugin-clock")).replaceAll("\\", "/")).toBe("plugins/clock");
    const legacy = folders.filter((folder) => folder !== "plugin-clock");
    expect(legacy).toHaveLength(32);
    for (const folder of legacy) {
      expect(existsSync(join(packageDir(folder), "package.json"))).toBe(true);
    }
  });

  describe.each(folders)("%s", (folder) => {
    test("plugin.json exists and parses", () => {
      expect(existsSync(join(packageDir(folder), "plugin.json"))).toBe(true);
      const raw = JSON.parse(readFileSync(join(packageDir(folder), "plugin.json"), "utf8"));
      expect(parsePluginManifest(raw).ok).toBe(true);
    });

    test("id, version and description follow the package", () => {
      const pkg = packageJson(folder);
      const loaded = manifestOf(folder);
      expect(loaded.manifest.id).toBe(idFromPackageName(pkg.name));
      expect(loaded.manifest.version).toBe(pkg.version);
      expect(loaded.manifest.description.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    });
  });

  test.each(SINGLE_PLUGIN_IDS)("%s has the id %s", (folder, id) => {
    expect(manifestOf(folder).manifest.id).toBe(id);
  });

  test("the OpenCode named manifest entry selects the native harness identity", () => {
    expect(selectPluginEntry(manifestOf("plugin-harnesses").manifest, "OpenCode", "0.1.0"))
      .toMatchObject({ ok: true, name: "opencode" });
  });

  test("computer-tools is experimental", () => {
    expect(manifestOf("plugin-computer-tools").manifest.experimental).toBe(true);
  });

  test.each(Object.keys(BUNDLED_MODULES).filter((specifier) => specifier.startsWith("@agent-harness/plugin-")))("%s has a manifest", (specifier) => {
    const folder = specifier.split("/")[1] as string;
    expect(folders).toContain(folder);
    expect(existsSync(join(packageDir(folder), "plugin.json"))).toBe(true);
  });

  test.each(folders)("%s: capabilities are the union of its plugins", (folder) => {
    const union = new Set<string>();
    for (const [specifier, module] of Object.entries(BUNDLED_MODULES)) {
      if (specifier.split("/")[1] !== folder) continue;
      const capabilities = (module as { default?: { capabilities?: unknown } }).default?.capabilities;
      if (!Array.isArray(capabilities)) continue;
      for (const capability of capabilities) if (typeof capability === "string") union.add(capability);
    }
    const declared = new Set(manifestOf(folder).manifest.capabilities as readonly string[]);
    expect([...declared].sort()).toEqual([...union].sort());
  });
});
