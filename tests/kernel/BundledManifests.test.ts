import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { BUNDLED_MODULES } from "../../apps/agent-harness-api/src/Modules.ts";
import { DESCRIPTION_MAX, idFromPackageName, loadPluginManifest, parsePluginManifest } from "@agent-harness/kernel";

const PACKAGES = join(import.meta.dir, "..", "..", "packages");
const folders = readdirSync(PACKAGES).filter((name) => name.startsWith("plugin-"));
const packageJson = (folder: string): { name: string; version: string } => JSON.parse(readFileSync(join(PACKAGES, folder, "package.json"), "utf8"));
const manifestOf = (folder: string) => {
  const loaded = loadPluginManifest(join(PACKAGES, folder));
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
  test("the packages are found on disk", () => {
    expect(folders.length).toBe(33);
  });

  describe.each(folders)("%s", (folder) => {
    test("plugin.json exists and parses", () => {
      expect(existsSync(join(PACKAGES, folder, "plugin.json"))).toBe(true);
      const raw = JSON.parse(readFileSync(join(PACKAGES, folder, "plugin.json"), "utf8"));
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

  test("computer-tools is experimental", () => {
    expect(manifestOf("plugin-computer-tools").manifest.experimental).toBe(true);
  });

  test.each(Object.keys(BUNDLED_MODULES).filter((specifier) => specifier.startsWith("@agent-harness/plugin-")))("%s has a manifest", (specifier) => {
    const folder = specifier.split("/")[1] as string;
    expect(folders).toContain(folder);
    expect(existsSync(join(PACKAGES, folder, "plugin.json"))).toBe(true);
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
