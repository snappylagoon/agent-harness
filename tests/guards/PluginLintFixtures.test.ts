// Guard fixtures for the standalone plugin linter (packages/plugin-lint).
// Every case writes a temporary package under the OS temp directory and
// exercises scan, lintPlugin and lintManifest through their public entry
// points. Assertions on bad cases are by file/specifier or by non-empty
// diagnostics, never by a rule id (the engine owns the policy ids).

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { scan } from "@agent-harness/plugin-lint/Scan";
import { lintPlugin } from "@agent-harness/plugin-lint/Plugin";
import { lintManifest } from "@agent-harness/plugin-lint/Manifest";
import type { Diagnostic, Finding } from "@agent-harness/plugin-lint/Types";


type Files = Record<string, string>;

const HOST_VERSION = "0.1.0";
const SDK_VERSION = "0.1.0";
const FIXTURE_PACKAGE = "@agent-harness/plugin-fixture";

const created: string[] = [];
afterAll(() => {
  for (const dir of created.reverse()) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

function writeFixture(files: Files): string {
  const root = mkdtempSync(join(tmpdir(), "plugin-lint-"));
  created.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return root;
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function packageJson(name: string, extra: Record<string, unknown> = {}): string {
  return json({ name, version: "0.1.0", type: "module", private: true, ...extra });
}

/** A plugin package manifest that declares the public SDK peer and a repo-shaped export map. */
function pluginPackageJson(name: string, extra: Record<string, unknown> = {}): string {
  return packageJson(name, {
    exports: { ".": "./src/index.ts", "./*": "./src/*.ts" },
    peerDependencies: { "@agent-harness/plugin-sdk": SDK_VERSION },
    ...extra,
  });
}

/** A valid plugin.json for the fixture id; `id` matches the package name derivation. */
function manifestJson(extra: Record<string, unknown> = {}): string {
  return json({
    id: "fixture",
    title: "Fixture",
    description: "A temporary plugin fixture for the lint tests.",
    version: "0.1.0",
    category: "other",
    experimental: false,
    capabilities: [],
    ...extra,
  });
}

/** The mountable source of the fixture entry: its runtime name and capabilities agree with the manifest. */
function entrySource(name: string): string {
  return `import { definePlugin } from "@agent-harness/plugin-sdk";\n\nexport default definePlugin({ name: "${name}", capabilities: [], apply() {} });\n`;
}

/** A stub of the public SDK peer so a valid bare import resolves to a real package. */
const SDK_STUB: Files = {
  "node_modules/@agent-harness/plugin-sdk/package.json": packageJson("@agent-harness/plugin-sdk", {
    exports: { ".": "./index.js" },
  }),
  "node_modules/@agent-harness/plugin-sdk/index.js": [
    "export const Service = class {};",
    "export const Context = class {};",
    "export const definePlugin = (p) => p;",
    "export class SystemClock {}",
    "export class ManualClock {}",
    "",
  ].join("\n"),
};

/** A fixture package that is unambiguously a plugin: `plugin-` name plus a valid manifest. */
function pluginFiles(src: string, packageExtra: Record<string, unknown> = {}, manifestExtra: Record<string, unknown> = {}): Files {
  return {
    "package.json": pluginPackageJson(FIXTURE_PACKAGE, packageExtra),
    "plugin.json": manifestJson(manifestExtra),
    ...SDK_STUB,
    "src/index.ts": src,
  };
}


type ExpectedFinding = { file: string; specifier?: string; typeOnly?: boolean; computed?: boolean };

function matches(finding: Finding, expected: ExpectedFinding): boolean {
  if (finding.file !== expected.file) {
    return false;
  }
  if (expected.specifier !== undefined && finding.specifier !== expected.specifier) {
    return false;
  }
  if (expected.typeOnly !== undefined && finding.typeOnly !== expected.typeOnly) {
    return false;
  }
  if (expected.computed !== undefined && finding.computed !== expected.computed) {
    return false;
  }
  return true;
}


describe("scan", () => {
  const rows: readonly (readonly [label: string, src: string, expected: readonly ExpectedFinding[]])[] = [
    ["a static import", 'import { x } from "@agent-harness/core";\n', [{ file: "src/index.ts", specifier: "@agent-harness/core" }]],
    ["a type-only import", 'import type { X } from "@agent-harness/core";\n', [{ file: "src/index.ts", specifier: "@agent-harness/core", typeOnly: true }]],
    ["an export-from", 'export { x } from "@agent-harness/core";\n', [{ file: "src/index.ts", specifier: "@agent-harness/core" }]],
    ["a type-only re-export", 'export type { X } from "@agent-harness/core";\n', [{ file: "src/index.ts", specifier: "@agent-harness/core", typeOnly: true }]],
    ["a star re-export", 'export * from "@agent-harness/core";\n', [{ file: "src/index.ts", specifier: "@agent-harness/core" }]],
    ["a side-effect import", 'import "@agent-harness/core";\n', [{ file: "src/index.ts", specifier: "@agent-harness/core" }]],
    ["a dynamic import", 'const m = await import("@agent-harness/core");\n', [{ file: "src/index.ts", specifier: "@agent-harness/core" }]],
    ["a computed dynamic import", 'const spec = "@agent-harness/core";\nconst m = await import(spec);\n', [{ file: "src/index.ts", computed: true }]],
    ["an import-equals", 'import core = require("@agent-harness/core");\n', [{ file: "src/index.ts", specifier: "@agent-harness/core" }]],
    ["a require call", 'const core = require("@agent-harness/core");\nexport { core };\n', [{ file: "src/index.ts", specifier: "@agent-harness/core" }]],
  ];

  test.each(rows)("reports %s", (_label, src, expected) => {
    const root = writeFixture({ "package.json": packageJson(FIXTURE_PACKAGE), "src/index.ts": src });
    const findings = scan(root);
    for (const want of expected) {
      expect(findings.some((f) => matches(f, want)), `no finding ${JSON.stringify(want)} in ${JSON.stringify(findings)}`).toBe(true);
    }
  });

  test("resolves a local helper to its real file", () => {
    const root = writeFixture({
      "package.json": packageJson(FIXTURE_PACKAGE),
      "src/index.ts": 'import { helper } from "./helper";\nexport { helper };\n',
      "src/helper.ts": "export const helper = 1;\n",
    });
    const finding = scan(root).find((f) => f.specifier === "./helper");
    expect(finding, "expected the ./helper import").toBeDefined();
    expect(finding!.file).toBe("src/index.ts");
    const resolved = realpathSync(join(root, "src", "helper.ts")).replaceAll("\\", "/");
    expect((finding!.resolved ?? "").replaceAll("\\", "/")).toBe(resolved);
  });

  test("resolves the public SDK peer to its stubbed package", () => {
    const root = writeFixture({
      ...SDK_STUB,
      "package.json": pluginPackageJson(FIXTURE_PACKAGE),
      "src/index.ts": 'import { Service } from "@agent-harness/plugin-sdk";\nexport default Service;\n',
    });
    const finding = scan(root).find((f) => f.specifier === "@agent-harness/plugin-sdk");
    expect(finding, "expected the SDK import").toBeDefined();
    expect(finding!.owner).toBe("@agent-harness/plugin-sdk");
    expect(finding!.resolved).toBeTruthy();
  });

  test("ignores a module path string in a configuration object", () => {
    const root = writeFixture({
      "package.json": packageJson(FIXTURE_PACKAGE),
      "src/config.ts": 'export const config = { module: "@agent-harness/plugin-sdk/System" };\n',
    });
    expect(scan(root).filter((f) => f.specifier.includes("plugin-sdk"))).toEqual([]);
  });
  test("skips generated Tauri target and resources output but scans legitimate source directories", () => {
    const root = writeFixture({
      "package.json": packageJson(FIXTURE_PACKAGE),
      "src/index.ts": 'import "@agent-harness/core";\n',
      "src/resources/keep.ts": 'import "@agent-harness/core";\n',
      "src/target/keep.ts": 'import "@agent-harness/core";\n',
      "src-tauri/target/generated.js": 'import "@agent-harness/core";\n',
      "src-tauri/resources/bundle.js": 'import "@agent-harness/core";\n',
    });
    expect(scan(root).map((f) => f.file).sort()).toEqual(["src/index.ts", "src/resources/keep.ts", "src/target/keep.ts"]);
  });

});


type PluginGoodRow = { readonly name: string; readonly files: Files };
type PluginBadRow = { readonly name: string; readonly src: string; readonly specifier?: string; readonly packageExtra?: Record<string, unknown> };

describe("lintPlugin", () => {
  const good: PluginGoodRow[] = [
    {
      name: "a single-entry plugin",
      files: {
        "package.json": pluginPackageJson(FIXTURE_PACKAGE),
        "plugin.json": manifestJson(),
        ...SDK_STUB,
        "src/index.ts": entrySource("fixture"),
      },
    },
    {
      name: "a multi-entry plugin with matching runtime names",
      files: {
        "package.json": json({
          name: FIXTURE_PACKAGE,
          version: "0.1.0",
          type: "module",
          private: true,
          exports: { ".": "./src/index.ts", "./System": "./src/System.ts", "./Manual": "./src/Manual.ts" },
          peerDependencies: { "@agent-harness/plugin-sdk": SDK_VERSION },
        }),
        "plugin.json": manifestJson({ entries: { System: { name: "fixture-system" }, Manual: { name: "fixture-manual" } } }),
        ...SDK_STUB,
        "src/index.ts": 'export { default as system } from "./System";\nexport { default as manual } from "./Manual";\n',
        "src/System.ts": entrySource("fixture-system"),
        "src/Manual.ts": entrySource("fixture-manual"),
      },
    },
    {
      name: "a worker entrypoint beside the main entry",
      files: {
        "package.json": json({
          name: FIXTURE_PACKAGE,
          version: "0.1.0",
          type: "module",
          private: true,
          exports: { ".": "./src/index.ts", "./Worker": "./src/Worker.ts" },
          peerDependencies: { "@agent-harness/plugin-sdk": SDK_VERSION },
        }),
        "plugin.json": manifestJson(),
        ...SDK_STUB,
        "src/index.ts": 'import { definePlugin } from "@agent-harness/plugin-sdk";\nimport { runTask } from "./Worker";\n\nexport default definePlugin({ name: "fixture", capabilities: [], apply() { void runTask; } });\n',
        "src/Worker.ts": 'import { definePlugin } from "@agent-harness/plugin-sdk";\n\nexport const runTask = definePlugin;\n',
      },
    },
    {
      name: "a library with no mountable entry",
      files: {
        "package.json": json({
          name: FIXTURE_PACKAGE,
          version: "0.1.0",
          type: "module",
          private: true,
          exports: { ".": "./src/index.ts", "./Helper": "./src/Helper.ts" },
          peerDependencies: { "@agent-harness/plugin-sdk": SDK_VERSION },
        }),
        "plugin.json": manifestJson(),
        ...SDK_STUB,
        "src/index.ts": 'export { helper } from "./Helper";\n',
        "src/Helper.ts": 'import type { Context } from "@agent-harness/plugin-sdk";\nexport const helper = (ctx: Context) => ctx;\n',
      },
    },
    {
      name: "a configuration string and a local helper",
      files: {
        "package.json": packageJson(FIXTURE_PACKAGE),
        "src/config.ts": 'export const config = { module: "@agent-harness/plugin-sdk/System" };\n',
        "src/helper.ts": "export const helper = 1;\n",
        "src/index.ts": 'import { helper } from "./helper";\nexport { helper };\n',
      },
    },
  ];

  test.each(good)("accepts $name", ({ files }) => {
    expect(lintPlugin(writeFixture(files))).toEqual([]);
  });

  const bad: PluginBadRow[] = [
    { name: "an engine implementation package", src: 'import { x } from "@agent-harness/core";\n', specifier: "@agent-harness/core" },
    { name: "another plugin implementation", src: 'import { x } from "@agent-harness/plugin-code-graph";\n', specifier: "@agent-harness/plugin-code-graph" },
    { name: "a private SDK subpath", src: 'import { x } from "@agent-harness/plugin-sdk/private";\n', specifier: "@agent-harness/plugin-sdk/private" },
    { name: "a type-only re-export of the engine", src: 'export type { X } from "@agent-harness/core";\n', specifier: "@agent-harness/core" },
    { name: "a side-effect import of the engine", src: 'import "@agent-harness/core";\n', specifier: "@agent-harness/core" },
    { name: "a dynamic import of the engine", src: 'const m = await import("@agent-harness/core");\n', specifier: "@agent-harness/core" },
    { name: "a computed dynamic import", src: 'const spec = "@agent-harness/core";\nconst m = await import(spec);\n' },
    { name: "an undeclared third-party import", src: 'import { z } from "zod";\n', specifier: "zod" },
    { name: "a dev-only dependency used at runtime", src: 'import { t } from "test-helper";\n', specifier: "test-helper", packageExtra: { devDependencies: { "test-helper": "1.0.0" } } },
    { name: "a relative escape", src: 'import { x } from "../../core/src/y";\n', specifier: "../../core/src/y" },
  ];

  test.each(bad)("rejects $name", ({ src, specifier, packageExtra }) => {
    const root = writeFixture(pluginFiles(src, packageExtra));
    const diagnostics = lintPlugin(root);
    expect(diagnostics.length, "expected at least one diagnostic").toBeGreaterThan(0);
    if (specifier !== undefined) {
      expect(diagnostics.some((d) => d.specifier === specifier), `no diagnostic for ${specifier} in ${JSON.stringify(diagnostics)}`).toBe(true);
    } else {
      expect(diagnostics.some((d) => d.file === "src/index.ts"), JSON.stringify(diagnostics)).toBe(true);
    }
  });

  test("rejects an alias that resolves into sibling source", () => {
    const root = writeFixture({
      ...pluginFiles('import { x } from "@engine/Thing";\n'),
      "tsconfig.json": json({ compilerOptions: { baseUrl: ".", paths: { "@engine/*": ["../core/src/*"] } } }),
    });
    const diagnostics = lintPlugin(root);
    expect(diagnostics.length, "expected at least one diagnostic").toBeGreaterThan(0);
    expect(diagnostics.some((d) => d.file === "src/index.ts"), JSON.stringify(diagnostics)).toBe(true);
  });

  test("rejects a linked directory that escapes into sibling source", () => {
    const root = writeFixture(pluginFiles('import { x } from "./escape/source";\n'));
    const sibling = writeFixture({ "source.ts": "export const x = 1;\n" });
    symlinkSync(sibling, join(root, "src", "escape"), process.platform === "win32" ? "junction" : "dir");
    const diagnostics = lintPlugin(root);
    expect(diagnostics.length, "expected at least one diagnostic").toBeGreaterThan(0);
    expect(diagnostics.some((d) => d.file === "src/index.ts"), JSON.stringify(diagnostics)).toBe(true);
  });

  /** A temp Bun workspace with a real packages/plugin-sdk package beside packages/plugin-fixture. */
  function workspaceFixture(
    src: string,
    options: {
      readonly peer?: boolean;
      readonly link?: boolean;
      readonly sdkPackage?: Record<string, unknown>;
      readonly extraFiles?: Files;
    } = {},
  ): { readonly plugin: string; readonly sdk: string } {
    const workspace = writeFixture({
      ...(options.extraFiles ?? {}),
      "package.json": json({ name: "fixture-workspace", private: true, workspaces: ["packages/*"] }),
      "packages/plugin-sdk/package.json": packageJson(
        "@agent-harness/plugin-sdk",
        options.sdkPackage ?? { exports: { ".": "./src/index.ts", "./*": { repo: "./src/*.ts" } } },
      ),
      "packages/plugin-sdk/src/index.ts": "export const definePlugin = (p: unknown) => p;\nexport const Service = class {};\n",
      "packages/plugin-sdk/src/private.ts": "export const secret = 1;\n",
      "packages/plugin-fixture/package.json": packageJson(FIXTURE_PACKAGE, {
        exports: { ".": "./src/index.ts", "./*": "./src/*.ts" },
        ...(options.peer === false ? {} : { peerDependencies: { "@agent-harness/plugin-sdk": SDK_VERSION } }),
      }),
      "packages/plugin-fixture/plugin.json": manifestJson(),
      "packages/plugin-fixture/src/index.ts": src,
    });
    const sdk = join(workspace, "packages", "plugin-sdk");
    const plugin = join(workspace, "packages", "plugin-fixture");
    if (options.link === true) {
      mkdirSync(join(plugin, "node_modules", "@agent-harness"), { recursive: true });
      symlinkSync(sdk, join(plugin, "node_modules", "@agent-harness", "plugin-sdk"), process.platform === "win32" ? "junction" : "dir");
    }
    return { plugin, sdk };
  }

  test("accepts the public SDK peer from the workspace package", () => {
    const { plugin } = workspaceFixture(entrySource("fixture"));
    expect(lintPlugin(plugin)).toEqual([]);
  });

  test("accepts the public SDK peer through a workspace node_modules link", () => {
    const { plugin } = workspaceFixture(entrySource("fixture"), { link: true });
    expect(lintPlugin(plugin)).toEqual([]);
  });

  test("rejects a deep SDK subpath exported by the workspace package", () => {
    const { plugin } = workspaceFixture('import { secret } from "@agent-harness/plugin-sdk/private";\nexport default secret;\n');
    const diagnostics = lintPlugin(plugin);
    expect(diagnostics.some((d) => d.specifier === "@agent-harness/plugin-sdk/private"), JSON.stringify(diagnostics)).toBe(true);
  });

  test("rejects an undeclared workspace SDK peer", () => {
    const { plugin } = workspaceFixture(entrySource("fixture"), { peer: false });
    const diagnostics = lintPlugin(plugin);
    expect(diagnostics.some((d) => d.specifier === "@agent-harness/plugin-sdk"), JSON.stringify(diagnostics)).toBe(true);
  });

  test("rejects an alias that maps the public SDK name to a private SDK target", () => {
    const { plugin } = workspaceFixture(entrySource("fixture"));
    writeFileSync(
      join(plugin, "tsconfig.json"),
      json({ compilerOptions: { baseUrl: ".", paths: { "@agent-harness/plugin-sdk": ["../plugin-sdk/src/private.ts"] } } }),
    );
    const diagnostics = lintPlugin(plugin);
    expect(diagnostics.some((d) => d.file === "src/index.ts" && d.specifier === "@agent-harness/plugin-sdk"), JSON.stringify(diagnostics)).toBe(true);
    expect(diagnostics.some((d) => d.file === "tsconfig.json"), JSON.stringify(diagnostics)).toBe(true);
  });

  test("rejects an alias that maps the public SDK name to another engine package", () => {
    const workspace = writeFixture({
      "package.json": json({ name: "fixture-workspace", private: true, workspaces: ["packages/*"] }),
      "packages/core/package.json": packageJson("@agent-harness/core", { exports: { ".": "./src/index.ts" } }),
      "packages/core/src/index.ts": "export const core = 1;\n",
      "packages/plugin-fixture/package.json": pluginPackageJson(FIXTURE_PACKAGE),
      "packages/plugin-fixture/plugin.json": manifestJson(),
      "packages/plugin-fixture/src/index.ts": entrySource("fixture"),
      "packages/plugin-fixture/tsconfig.json": json({
        compilerOptions: { baseUrl: ".", paths: { "@agent-harness/plugin-sdk": ["../core/src/index.ts"] } },
      }),
    });
    const diagnostics = lintPlugin(join(workspace, "packages", "plugin-fixture"));
    expect(diagnostics.some((d) => d.file === "src/index.ts" && d.specifier === "@agent-harness/plugin-sdk"), JSON.stringify(diagnostics)).toBe(true);
  });

  test("rejects a relative escape into the workspace SDK source", () => {
    const { plugin } = workspaceFixture('import { definePlugin } from "../../plugin-sdk/src/index";\nexport default definePlugin({});\n');
    const diagnostics = lintPlugin(plugin);
    expect(diagnostics.some((d) => d.file === "src/index.ts"), JSON.stringify(diagnostics)).toBe(true);
  });

  test("accepts a legitimately vendored SDK inside the plugin folder", () => {
    const root = writeFixture({
      "package.json": pluginPackageJson(FIXTURE_PACKAGE, {
        devDependencies: { "@agent-harness/plugin-sdk": "file:./vendor/plugin-sdk" },
      }),
      "plugin.json": manifestJson(),
      "vendor/plugin-sdk/package.json": packageJson("@agent-harness/plugin-sdk", { exports: { ".": "./index.js" } }),
      "vendor/plugin-sdk/index.js": "export const definePlugin = (p) => p;\nexport const Service = class {};\n",
      "src/index.ts": entrySource("fixture"),
    });
    mkdirSync(join(root, "node_modules", "@agent-harness"), { recursive: true });
    symlinkSync(
      join(root, "vendor", "plugin-sdk"),
      join(root, "node_modules", "@agent-harness", "plugin-sdk"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(lintPlugin(root)).toEqual([]);
  });

  test("rejects an alias to a private file of a vendored SDK", () => {
    const root = writeFixture({
      "package.json": pluginPackageJson(FIXTURE_PACKAGE, {
        devDependencies: { "@agent-harness/plugin-sdk": "file:./vendor/plugin-sdk" },
      }),
      "plugin.json": manifestJson(),
      "vendor/plugin-sdk/package.json": packageJson("@agent-harness/plugin-sdk", { exports: { ".": "./index.js" } }),
      "vendor/plugin-sdk/index.js": "export const definePlugin = (p) => p;\n",
      "vendor/plugin-sdk/private.js": "export const secret = 1;\n",
      "src/index.ts": entrySource("fixture"),
      "tsconfig.json": json({ compilerOptions: { baseUrl: ".", paths: { "@agent-harness/plugin-sdk": ["./vendor/plugin-sdk/private.js"] } } }),
    });
    const diagnostics = lintPlugin(root);
    expect(diagnostics.some((d) => d.file === "src/index.ts" && d.specifier === "@agent-harness/plugin-sdk"), JSON.stringify(diagnostics)).toBe(true);
  });

  test("rejects an alias to a different same-named SDK while the canonical SDK is present", () => {
    const { plugin } = workspaceFixture(entrySource("fixture"), {
      extraFiles: {
        "other-sdk/package.json": packageJson("@agent-harness/plugin-sdk", { exports: { ".": "./src/index.ts" } }),
        "other-sdk/src/index.ts": "export const fake = 1;\n",
      },
    });
    writeFileSync(
      join(plugin, "tsconfig.json"),
      json({ compilerOptions: { baseUrl: ".", paths: { "@agent-harness/plugin-sdk": ["../../other-sdk/src/index.ts"] } } }),
    );
    const diagnostics = lintPlugin(plugin);
    expect(diagnostics.some((d) => d.file === "src/index.ts" && d.specifier === "@agent-harness/plugin-sdk"), JSON.stringify(diagnostics)).toBe(true);
  });

  test("rejects an SDK root import denied by the package exports map", () => {
    const { plugin } = workspaceFixture(entrySource("fixture"), {
      sdkPackage: { exports: { "./Other": "./src/Other.ts" }, main: "./src/index.ts" },
      extraFiles: { "packages/plugin-sdk/src/Other.ts": "export const other = 1;\n" },
    });
    const diagnostics = lintPlugin(plugin);
    expect(diagnostics.some((d) => d.file === "src/index.ts" && d.specifier === "@agent-harness/plugin-sdk"), JSON.stringify(diagnostics)).toBe(true);
  });
});


type ManifestBadRow = { readonly name: string; readonly manifest: Record<string, unknown>; readonly packageExtra?: Record<string, unknown> };

describe("lintManifest", () => {
  const call = (root: string): Diagnostic[] => lintManifest(root, HOST_VERSION, SDK_VERSION);

  const good: PluginGoodRow[] = [
    {
      name: "a minimal single-entry manifest",
      files: {
        "package.json": pluginPackageJson(FIXTURE_PACKAGE),
        "plugin.json": manifestJson(),
        ...SDK_STUB,
        "src/index.ts": entrySource("fixture"),
      },
    },
    {
      name: "a min_host_version the host satisfies",
      files: {
        "package.json": pluginPackageJson(FIXTURE_PACKAGE),
        "plugin.json": manifestJson({ min_host_version: HOST_VERSION }),
        ...SDK_STUB,
        "src/index.ts": entrySource("fixture"),
      },
    },
    {
      name: "a multi-entry manifest with matching runtime names",
      files: {
        "package.json": json({
          name: FIXTURE_PACKAGE,
          version: "0.1.0",
          type: "module",
          private: true,
          exports: { ".": "./src/index.ts", "./System": "./src/System.ts", "./Manual": "./src/Manual.ts" },
          peerDependencies: { "@agent-harness/plugin-sdk": SDK_VERSION },
        }),
        "plugin.json": manifestJson({ entries: { System: { name: "fixture-system" }, Manual: { name: "fixture-manual" } } }),
        ...SDK_STUB,
        "src/index.ts": 'export { default as system } from "./System";\nexport { default as manual } from "./Manual";\n',
        "src/System.ts": entrySource("fixture-system"),
        "src/Manual.ts": entrySource("fixture-manual"),
      },
    },
  ];

  test.each(good)("accepts $name", ({ files }) => {
    expect(call(writeFixture(files))).toEqual([]);
  });

  const bad: ManifestBadRow[] = [
    { name: "a manifest missing its id", manifest: { title: "Fixture", description: "A fixture.", version: "0.1.0", category: "other", experimental: false, capabilities: [] } },
    { name: "a non-kebab-case id", manifest: { id: "BadId!", title: "Fixture", description: "A fixture.", version: "0.1.0", category: "other", experimental: false, capabilities: [] } },
    { name: "an over-long description", manifest: { id: "fixture", title: "Fixture", description: "x".repeat(121), version: "0.1.0", category: "other", experimental: false, capabilities: [] } },
    { name: "an unknown manifest field", manifest: { id: "fixture", title: "Fixture", description: "A fixture.", version: "0.1.0", category: "other", experimental: false, capabilities: [], trust: "bundled" } },
    { name: "an unknown category", manifest: { id: "fixture", title: "Fixture", description: "A fixture.", version: "0.1.0", category: "nope", experimental: false, capabilities: [] } },
    { name: "a min_host_version the host does not satisfy", manifest: { id: "fixture", title: "Fixture", description: "A fixture.", version: "0.1.0", category: "other", experimental: false, capabilities: [], min_host_version: "2.0.0" } },
    { name: "an entry whose min_host_version the host does not satisfy", manifest: { id: "fixture", title: "Fixture", description: "A fixture.", version: "0.1.0", category: "other", experimental: false, capabilities: [], entries: { System: { name: "fixture-system", min_host_version: "2.0.0" } } } },
    { name: "an SDK peer the host does not provide", manifest: { id: "fixture", title: "Fixture", description: "A fixture.", version: "0.1.0", category: "other", experimental: false, capabilities: [] }, packageExtra: { peerDependencies: { "@agent-harness/plugin-sdk": "2.0.0" } } },
  ];

  test.each(bad)("rejects $name", ({ manifest, packageExtra }) => {
    const root = writeFixture({
      "package.json": pluginPackageJson(FIXTURE_PACKAGE, packageExtra),
      "plugin.json": json(manifest),
      ...SDK_STUB,
      "src/index.ts": entrySource("fixture"),
    });
    expect(call(root).length, "expected at least one diagnostic").toBeGreaterThan(0);
  });
});
