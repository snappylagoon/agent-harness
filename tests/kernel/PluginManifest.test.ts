import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  checkManifestAgainstCode,
  loadPluginManifest,
  manifestFolderOf,
  ManifestErrorCode,
  ManifestMismatchCode,
  ManifestSource,
  parsePluginManifest,
  PluginCategory,
} from "@agent-harness/kernel";
import type { PluginManifest } from "@agent-harness/kernel";

const minimal = { id: "clock", title: "Clock", description: "Tells the time.", version: "1.0.0" };

const codesOf = (raw: unknown): string[] => {
  const result = parsePluginManifest(raw);
  return result.ok ? [] : result.errors.map((error) => error.code);
};

describe("parsePluginManifest", () => {
  test("a minimal manifest gets the defaults", () => {
    const result = parsePluginManifest(minimal);
    expect(result).toEqual({ ok: true, manifest: { ...minimal, category: PluginCategory.Other, experimental: false, capabilities: [] } });
  });

  test("a full manifest maps min_host_version to minHostVersion", () => {
    const result = parsePluginManifest({
      ...minimal,
      min_host_version: "2.0.0",
      author: "Ada",
      repo: "github:ada/clock",
      homepage: "https://example.com",
      category: "voice",
      experimental: true,
      capabilities: ["contribute_tools", "data:notes"],
      entry: "dist/index.js",
    });
    expect(result).toEqual({
      ok: true,
      manifest: {
        ...minimal,
        minHostVersion: "2.0.0",
        author: "Ada",
        repo: "github:ada/clock",
        homepage: "https://example.com",
        category: "voice",
        experimental: true,
        capabilities: ["contribute_tools", "data:notes"],
        entry: "dist/index.js",
      },
    });
  });

  test.each([
    ["not an object", [], ManifestErrorCode.NotObject],
    ["null", null, ManifestErrorCode.NotObject],
    ["missing id", { ...minimal, id: undefined }, ManifestErrorCode.MissingField],
    ["title of the wrong type", { ...minimal, title: 3 }, ManifestErrorCode.WrongType],
    ["id not kebab-case", { ...minimal, id: "Clock_X" }, ManifestErrorCode.BadId],
    ["description too long", { ...minimal, description: "x".repeat(121) }, ManifestErrorCode.DescriptionTooLong],
    ["unknown category", { ...minimal, category: "games" }, ManifestErrorCode.BadCategory],
    ["unknown capability", { ...minimal, capabilities: ["nope"] }, ManifestErrorCode.BadCapability],
    ["bad repo", { ...minimal, repo: "ada/clock" }, ManifestErrorCode.BadRepo],
    ["unknown field", { ...minimal, color: "red" }, ManifestErrorCode.UnknownField],
    ["camelCase field is unknown", { ...minimal, minHostVersion: "1" }, ManifestErrorCode.UnknownField],
  ])("%s gives %s", (_name, raw, code) => {
    expect(codesOf(raw)).toContain(code);
  });

  test.each([
    [120, true],
    [121, false],
  ])("a description of %i characters is ok: %p", (length, ok) => {
    expect(parsePluginManifest({ ...minimal, description: "x".repeat(length) }).ok).toBe(ok);
  });
});

describe("loadPluginManifest", () => {
  const root = mkdtempSync(join(tmpdir(), "manifest-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const folder = (name: string, files: Record<string, string>): string => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    for (const [file, text] of Object.entries(files)) {
      writeFileSync(join(dir, file), text);
    }
    return dir;
  };

  test("plugin.json wins over package.json", () => {
    const dir = folder("both", { "plugin.json": JSON.stringify(minimal), "package.json": JSON.stringify({ name: "@x/plugin-other", version: "9.9.9" }) });
    const result = loadPluginManifest(dir);
    expect(result.ok && result.source).toBe(ManifestSource.PluginJson);
    expect(result.ok && result.manifest.id).toBe("clock");
  });

  test("package.json is the fallback", () => {
    const dir = folder("pkg", { "package.json": JSON.stringify({ name: "@agent-harness/plugin-clock", version: "0.3.0", description: "Clock." }) });
    const result = loadPluginManifest(dir);
    expect(result).toEqual({
      ok: true,
      source: ManifestSource.PackageJson,
      manifest: { id: "clock", title: "Clock", description: "Clock.", version: "0.3.0", category: "other", experimental: false, capabilities: [] },
    });
  });

  test("the fallback clips a long description to 120 with an ellipsis", () => {
    const dir = folder("long", { "package.json": JSON.stringify({ name: "@x/two-words", version: "1.0.0", description: "y".repeat(300) }) });
    const result = loadPluginManifest(dir);
    expect(result.ok && result.manifest.description.length).toBe(120);
    expect(result.ok && result.manifest.description.endsWith("…")).toBe(true);
    expect(result.ok && result.manifest.title).toBe("Two Words");
  });

  test("bad JSON gives a typed error", () => {
    const result = loadPluginManifest(folder("bad", { "plugin.json": "{nope" }));
    expect(result.ok ? [] : result.errors.map((error) => error.code)).toEqual([ManifestErrorCode.BadJson]);
  });

  test("a folder with neither file gives a typed error", () => {
    const result = loadPluginManifest(folder("empty", {}));
    expect(result.ok ? [] : result.errors.map((error) => error.code)).toEqual([ManifestErrorCode.Unreadable]);
  });

  test("manifestFolderOf finds the nearest package folder and stops at node_modules", () => {
    const dir = folder("walk", { "package.json": "{}" });
    mkdirSync(join(dir, "src", "deep"), { recursive: true });
    expect(manifestFolderOf(join(dir, "src", "deep", "index.ts"))).toBe(dir);
    const inside = join(root, "node_modules", "pkg", "src");
    mkdirSync(inside, { recursive: true });
    expect(manifestFolderOf(join(inside, "index.js"))).toBeUndefined();
  });
});

describe("checkManifestAgainstCode", () => {
  const manifest: PluginManifest = { ...minimal, category: "other", experimental: false, capabilities: ["contribute_tools", "data:notes"] };

  test("a match gives no mismatch; the order does not matter", () => {
    expect(checkManifestAgainstCode(manifest, { name: "clock", capabilities: ["data:notes", "contribute_tools"] })).toEqual([]);
  });

  test("a different name gives IdMismatch", () => {
    expect(checkManifestAgainstCode(manifest, { name: "other", capabilities: manifest.capabilities })).toEqual([
      { code: ManifestMismatchCode.IdMismatch, manifestId: "clock", codeName: "other" },
    ]);
  });

  test.each([
    [["contribute_tools"], [], ["data:notes"]],
    [["contribute_tools", "data:notes", "network:example.com"], ["network:example.com"], []],
    [undefined, [], ["contribute_tools", "data:notes"]],
  ] as const)("code capabilities %p give missing %p and extra %p", (code, missing, extra) => {
    expect(checkManifestAgainstCode(manifest, { name: "clock", capabilities: code })).toEqual([
      { code: ManifestMismatchCode.CapabilitiesMismatch, missing: [...missing], extra: [...extra] },
    ]);
  });
});
