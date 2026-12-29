// Guard fixtures for the standalone plugin linter (@agent-harness/plugin-lint).
// Every case writes a temporary package under the OS temp directory and
// exercises scan, lintPlugin and lintManifest through their public entry
// points. Assertions on bad cases are by file/specifier or by non-empty
// diagnostics, never by a rule id (the engine owns the policy ids).

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { resolveInstalledThirdParty, scan } from "@agent-harness/plugin-lint/Scan";
import { lintPlugin } from "@agent-harness/plugin-lint/Plugin";
import { lintManifest } from "@agent-harness/plugin-lint/Manifest";
import { ENGINE_SCOPE, SDK_PACKAGE } from "@agent-harness/plugin-lint/Names";
import type { Diagnostic, Finding } from "@agent-harness/plugin-lint/Types";

import { pluginLintTempDir } from "./PluginLintTemp";


type Files = Record<string, string>;

const HOST_VERSION = "0.1.0";
const SDK_VERSION = "0.1.0";
const FIXTURE_PACKAGE = "@agent-harness/plugin-fixture";
const SDK_SCOPE = ENGINE_SCOPE.slice(0, -1);
const SDK_NAME = SDK_PACKAGE.slice(ENGINE_SCOPE.length);

const created: string[] = [];
afterAll(() => {
  for (const dir of created.reverse()) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

function writeFixture(files: Files): string {
  const root = pluginLintTempDir("plugin-lint-");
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
      readonly packageExtra?: Record<string, unknown>;
    } = {},
  ): { readonly plugin: string; readonly sdk: string; readonly workspace: string } {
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
        ...(options.packageExtra ?? {}),
      }),
      "packages/plugin-fixture/plugin.json": manifestJson(),
      "packages/plugin-fixture/src/index.ts": src,
    });
    const sdk = join(workspace, "packages", "plugin-sdk");
    const plugin = join(workspace, "packages", "plugin-fixture");
    if (options.link === true) {
      mkdirSync(join(plugin, "node_modules", SDK_SCOPE), { recursive: true });
      symlinkSync(sdk, join(plugin, "node_modules", SDK_SCOPE, SDK_NAME), process.platform === "win32" ? "junction" : "dir");
    }
    return { plugin, sdk, workspace };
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
      "vendor/plugin-sdk/package.json": packageJson("@agent-harness/plugin-sdk", { exports: { ".": { types: "./index.d.ts", default: "./index.js" } } }),
      "vendor/plugin-sdk/index.d.ts": "export interface Options {}",
      "src/options.ts": 'import type { Options } from "@agent-harness/plugin-sdk"; export type Config = Options;',
      "vendor/plugin-sdk/index.js": "export const definePlugin = (p) => p;\nexport const Service = class {};\n",
      "src/index.ts": entrySource("fixture"),
    });
    mkdirSync(join(root, "node_modules", SDK_SCOPE), { recursive: true });
    symlinkSync(
      join(root, "vendor", "plugin-sdk"),
      join(root, "node_modules", SDK_SCOPE, SDK_NAME),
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

  describe("installed third-party imports outside the plugin folder", () => {
    const THIRD_PARTY = "third-party";
    const THIRD_PARTY_PACKAGE: Files = {
      "node_modules/third-party/package.json": packageJson(THIRD_PARTY, {
        version: "1.0.0",
        exports: { ".": "./index.js", "./public": "./public.js" },
      }),
      "node_modules/third-party/index.js": "export const value = 1;\n",
      "node_modules/third-party/public.js": "export const value = 2;\n",
      "node_modules/third-party/private.js": "export const secret = 3;\n",
    };
    const THIRD_PARTY_STORE = "node_modules/.bun/third-party@1.0.0/node_modules/third-party";
    const THIRD_PARTY_STORE_PACKAGE: Files = {
      [`${THIRD_PARTY_STORE}/package.json`]: packageJson(THIRD_PARTY, { version: "1.0.0", exports: { ".": "./index.js" } }),
      [`${THIRD_PARTY_STORE}/index.js`]: "export const value = 1;\n",
    };
    const declared = { dependencies: { [THIRD_PARTY]: "^1.0.0" } };
    const source = (specifier = THIRD_PARTY): string =>
      `import { value } from "${specifier}";\nvoid value;\n${entrySource("fixture")}`;

    type InstalledFixture = {
      readonly packageExtra?: Record<string, unknown>;
      readonly files?: Files;
      readonly link?: (plugin: string, workspace: string) => void;
    };

    const installed = (src: string, options: InstalledFixture = {}): string => {
      const { plugin, workspace } = workspaceFixture(src, {
        extraFiles: options.files ?? THIRD_PARTY_PACKAGE,
        ...(options.packageExtra === undefined ? {} : { packageExtra: options.packageExtra }),
      });
      options.link?.(plugin, workspace);
      return plugin;
    };

    const good: readonly { readonly name: string; readonly options: InstalledFixture }[] = [
      {
        name: "a declared runtime dependency in an ancestor node_modules",
        options: { packageExtra: declared },
      },
      {
        name: "a declared runtime dependency through a Bun store link",
        options: {
          packageExtra: declared,
          files: THIRD_PARTY_STORE_PACKAGE,
          link: (plugin, workspace) => {
            mkdirSync(join(plugin, "node_modules"), { recursive: true });
            symlinkSync(
              join(workspace, THIRD_PARTY_STORE),
              join(plugin, "node_modules", THIRD_PARTY),
              process.platform === "win32" ? "junction" : "dir",
            );
          },
        },
      },
      {
        name: "a legal wildcard declaration matching an installed version",
        options: {
          packageExtra: { dependencies: { [THIRD_PARTY]: "*" } },
          files: {
            "node_modules/third-party/package.json": packageJson(THIRD_PARTY, { version: "2.0.0", exports: { ".": "./index.js" } }),
            "node_modules/third-party/index.js": "export const value = 1;\n",
          },
        },
      },
    ];

    test.each(good)("accepts $name", ({ options }) => {
      expect(lintPlugin(installed(source(), options))).toEqual([]);
    });

    const bad: readonly {
      readonly name: string;
      readonly src: string;
      readonly specifier: string;
      readonly options?: InstalledFixture;
    }[] = [
      {
        name: "a production import of a dev-only installed dependency",
        src: source(),
        specifier: THIRD_PARTY,
        options: { packageExtra: { devDependencies: { [THIRD_PARTY]: "1.0.0" } } },
      },
      {
        name: "an undeclared installed dependency",
        src: source(),
        specifier: THIRD_PARTY,
      },
      {
        name: "a private file of a declared runtime dependency",
        src: source(`${THIRD_PARTY}/private`),
        specifier: `${THIRD_PARTY}/private`,
        options: { packageExtra: declared },
      },
      {
        name: "a root import denied by the dependency exports map",
        src: source(),
        specifier: THIRD_PARTY,
        options: {
          packageExtra: declared,
          files: {
            "node_modules/third-party/package.json": packageJson(THIRD_PARTY, { version: "1.0.0", exports: { "./public": "./public.js" } }),
            "node_modules/third-party/index.js": "export const value = 1;\n",
            "node_modules/third-party/public.js": "export const value = 2;\n",
          },
        },
      },
      {
        name: "a same-named third-party impostor through a tsconfig alias",
        src: source(),
        specifier: THIRD_PARTY,
        options: {
          packageExtra: declared,
          files: {
            ...THIRD_PARTY_PACKAGE,
            "other-third-party/package.json": packageJson(THIRD_PARTY, { version: "1.0.0", exports: { ".": "./src/index.ts" } }),
            "other-third-party/src/index.ts": "export const value = 99;\n",
            "packages/plugin-fixture/tsconfig.json": json({
              compilerOptions: { baseUrl: ".", paths: { "third-party": ["../../other-third-party/src/index.ts"] } },
            }),
          },
        },
      },
      {
        name: "a symlink to a sibling source package",
        src: source(),
        specifier: THIRD_PARTY,
        options: {
          packageExtra: declared,
          files: {
            "sibling/package.json": packageJson(THIRD_PARTY, { version: "1.0.0", exports: { ".": "./src/index.ts" } }),
            "sibling/src/index.ts": "export const value = 7;\n",
          },
          link: (plugin, workspace) => {
            mkdirSync(join(plugin, "node_modules"), { recursive: true });
            symlinkSync(
              join(workspace, "sibling"),
              join(plugin, "node_modules", THIRD_PARTY),
              process.platform === "win32" ? "junction" : "dir",
            );
          },
        },
      },
      {
        name: "a tsconfig baseUrl alias to a declared canonical dependency",
        src: source(),
        specifier: THIRD_PARTY,
        options: {
          packageExtra: declared,
          files: {
            ...THIRD_PARTY_PACKAGE,
            "packages/plugin-fixture/tsconfig.json": json({
              compilerOptions: { baseUrl: "../..", paths: { [THIRD_PARTY]: ["node_modules/third-party/index.js"] } },
            }),
          },
        },
      },
      {
        name: "a tsconfig alias through an inside-package symlink to a declared canonical dependency",
        src: source(),
        specifier: THIRD_PARTY,
        options: {
          packageExtra: declared,
          files: {
            ...THIRD_PARTY_PACKAGE,
            "packages/plugin-fixture/tsconfig.json": json({
              compilerOptions: { baseUrl: ".", paths: { [THIRD_PARTY]: ["./alias-dep/index.js"] } },
            }),
          },
          link: (plugin, workspace) => {
            symlinkSync(
              join(workspace, "node_modules", THIRD_PARTY),
              join(plugin, "alias-dep"),
              process.platform === "win32" ? "junction" : "dir",
            );
          },
        },
      },
      {
        name: "an import-first dependency export whose import condition target is missing",
        src: source(),
        specifier: THIRD_PARTY,
        options: {
          packageExtra: declared,
          files: {
            "node_modules/third-party/package.json": packageJson(THIRD_PARTY, {
              version: "1.0.0",
              exports: { ".": { import: "./missing.js", default: "./index.js" } },
            }),
            "node_modules/third-party/index.js": "export const value = 1;\n",
          },
        },
      },
      {
        name: "a declared dependency whose exports expose only types",
        src: source(),
        specifier: THIRD_PARTY,
        options: {
          packageExtra: declared,
          files: {
            "node_modules/third-party/package.json": packageJson(THIRD_PARTY, {
              version: "1.0.0",
              exports: { ".": { types: "./index.d.ts" } },
            }),
            "node_modules/third-party/index.d.ts": "export declare const value: number;\n",
          },
        },
      },
      {
        name: "a declared dependency whose exports expose only a custom condition",
        src: source(),
        specifier: THIRD_PARTY,
        options: {
          packageExtra: declared,
          files: {
            "node_modules/third-party/package.json": packageJson(THIRD_PARTY, {
              version: "1.0.0",
              exports: { ".": { custom: "./index.js" } },
            }),
            "node_modules/third-party/index.js": "export const value = 1;\n",
          },
        },
      },
      {
        name: "a declared dependency with no runtime entry, only declarations",
        src: source(),
        specifier: THIRD_PARTY,
        options: {
          packageExtra: declared,
          files: {
            "node_modules/third-party/package.json": packageJson(THIRD_PARTY, {
              version: "1.0.0",
              types: "./index.d.ts",
            }),
            "node_modules/third-party/index.d.ts": "export declare const value: number;\n",
          },
        },
      },
      {
        name: "a production entry reaching a dev-only installed dependency through a scripts path",
        src: `import { value } from "./scripts/helper";
void value;
${entrySource("fixture")}`,
        specifier: THIRD_PARTY,
        options: {
          packageExtra: { devDependencies: { [THIRD_PARTY]: "1.0.0" } },
          files: {
            ...THIRD_PARTY_PACKAGE,
            "packages/plugin-fixture/src/scripts/helper.ts": `import { value } from "${THIRD_PARTY}";
void value;
export const helper = value;
`,
          },
        },
      },
      {
        name: "an installed version outside the declared range",
        src: source(),
        specifier: THIRD_PARTY,
        options: {
          packageExtra: declared,
          files: {
            "node_modules/third-party/package.json": packageJson(THIRD_PARTY, { version: "2.0.0", exports: { ".": "./index.js" } }),
            "node_modules/third-party/index.js": "export const value = 1;\n",
          },
        },
      },
      {
        name: "an active import export mapped to a declaration file for a value import",
        src: source(),
        specifier: THIRD_PARTY,
        options: {
          packageExtra: declared,
          files: {
            "node_modules/third-party/package.json": packageJson(THIRD_PARTY, {
              version: "1.0.0",
              exports: { ".": { import: "./index.d.ts", default: "./index.js" } },
            }),
            "node_modules/third-party/index.d.ts": "export declare const value: number;\n",
            "node_modules/third-party/index.js": "export const value = 1;\n",
          },
        },
      },
      {
        name: "a dependency main escaping the package folder",
        src: source(),
        specifier: THIRD_PARTY,
        options: {
          packageExtra: declared,
          files: {
            "node_modules/third-party/package.json": packageJson(THIRD_PARTY, { version: "1.0.0", main: "./../outside.js" }),
            "node_modules/third-party/index.js": "export const value = 1;\n",
            "node_modules/outside.js": "export const value = 2;\n",
          },
        },
      },
    ];

    test.each(bad)("rejects $name", ({ src, specifier, options }) => {
      const diagnostics = lintPlugin(installed(src, options));
      expect(diagnostics.length, "expected at least one diagnostic").toBeGreaterThan(0);
      expect(diagnostics.some((d) => d.specifier === specifier), `no diagnostic for ${specifier} in ${JSON.stringify(diagnostics)}`).toBe(true);
    });

    test("accepts a declared runtime dependency through a symlinked ancestor root", () => {
      const { workspace } = workspaceFixture(source(), { extraFiles: THIRD_PARTY_PACKAGE, packageExtra: declared });
      const wrapper = writeFixture({});
      const linked = join(wrapper, "linked-workspace");
      symlinkSync(workspace, linked, process.platform === "win32" ? "junction" : "dir");
      expect(lintPlugin(join(linked, "packages", "plugin-fixture"))).toEqual([]);
    });

    test("accepts an Ajv-like package with main/types without ./ for runtime and import type in one file", () => {
      const files: Files = {
        "node_modules/third-party/package.json": packageJson(THIRD_PARTY, {
          version: "1.0.0",
          main: "dist/ajv.js",
          types: "dist/ajv.d.ts",
        }),
        "node_modules/third-party/dist/ajv.js": "export const value = 1;\n",
        "node_modules/third-party/dist/ajv.d.ts": "export declare const value: number;\nexport interface Options { readonly strict?: boolean; }\n",
      };
      const src = `import { value } from "${THIRD_PARTY}";
import type { Options } from "${THIRD_PARTY}";
const options: Options = {};
void value;
void options;
${entrySource("fixture")}`;
      expect(lintPlugin(installed(src, { files, packageExtra: declared }))).toEqual([]);
    });

    test("accepts a types-only export condition for an import type", () => {
      const files: Files = {
        "node_modules/third-party/package.json": packageJson(THIRD_PARTY, {
          version: "1.0.0",
          exports: { ".": { types: "./index.d.ts" } },
        }),
        "node_modules/third-party/index.d.ts": "export type Value = number;\nexport declare const value: Value;\n",
      };
      const src = `import type { Value } from "${THIRD_PARTY}";
export type Used = Value;
${entrySource("fixture")}`;
      expect(lintPlugin(installed(src, { files, packageExtra: declared }))).toEqual([]);
    });

    describe("scoped package names and ranges", () => {
      const SCOPED = "@scope/installed";
      const SCOPED_VERSION = "3.1181.0";

      const scopedInstalled = (
        version: string,
        declaredRange: string | undefined,
        exportsMap?: Record<string, unknown>,
      ): InstalledFixture => {
        const store = `node_modules/.bun/@scope+installed@${version}/node_modules/@scope/installed`;
        return {
          ...(declaredRange === undefined ? {} : { packageExtra: { dependencies: { [SCOPED]: declaredRange } } }),
          files: {
            [`${store}/package.json`]: packageJson(SCOPED, {
              version,
              ...(exportsMap === undefined ? { main: "./dist-cjs/index.js" } : { exports: exportsMap }),
            }),
            [`${store}/dist-cjs/index.js`]: "export const value = 1;\n",
            [`${store}/public.js`]: "export const value = 2;\n",
          },
          link: (plugin, workspace) => {
            mkdirSync(join(plugin, "node_modules", "@scope"), { recursive: true });
            symlinkSync(
              join(workspace, store),
              join(plugin, "node_modules", "@scope", "installed"),
              process.platform === "win32" ? "junction" : "dir",
            );
          },
        };
      };

      test("accepts a declared scoped runtime dependency through the Bun store public main", () => {
        const root = installed(source(SCOPED), scopedInstalled(SCOPED_VERSION, SCOPED_VERSION));
        const proof = resolveInstalledThirdParty(root, SCOPED);
        expect(proof).toMatchObject({
          kind: "installed",
          name: SCOPED,
          version: SCOPED_VERSION,
        });
        expect(proof.kind === "installed" ? proof.target : undefined).toContain(
          `node_modules/@scope/installed/dist-cjs/index.js`,
        );
        const reference = scan(root).find((f) => f.specifier === SCOPED);
        expect(reference?.origin).toBe("node_modules");
        expect(reference?.resolved).toContain(
          `node_modules/.bun/@scope+installed@${SCOPED_VERSION}/node_modules/@scope/installed/dist-cjs/index.js`,
        );
        expect(lintPlugin(root)).toEqual([]);
      });

      test("accepts an exported public subpath of a declared scoped dependency", () => {
        const options = scopedInstalled(SCOPED_VERSION, `^${SCOPED_VERSION}`, {
          ".": "./dist-cjs/index.js",
          "./public": "./public.js",
        });
        expect(lintPlugin(installed(source(`${SCOPED}/public`), options))).toEqual([]);
      });

      test.each([
        [
          "an undeclared scoped dependency",
          SCOPED,
          scopedInstalled(SCOPED_VERSION, undefined),
        ],
        [
          "a scoped dependency outside the declared range",
          SCOPED,
          scopedInstalled("3.1182.0", SCOPED_VERSION),
        ],
        [
          "a private subpath of a scoped dependency",
          `${SCOPED}/private`,
          scopedInstalled(SCOPED_VERSION, SCOPED_VERSION, { ".": "./dist-cjs/index.js" }),
        ],
      ] as const)("rejects %s", (_name, specifier, options) => {
        const diagnostics = lintPlugin(installed(source(specifier), options));
        expect(diagnostics.length, "expected at least one diagnostic").toBeGreaterThan(0);
        expect(diagnostics.some((d) => d.specifier === specifier), `no diagnostic for ${specifier} in ${JSON.stringify(diagnostics)}`).toBe(true);
      });
    });
  });
});

/** A temp workspace in the consolidated layout: `sdks/` holds the SDK, `plugins/clock` is the plugin. */
function mixedLayoutFixture(
  src: string,
  options: {
    readonly workspaces?: readonly string[];
    readonly extraFiles?: Files;
    readonly packageExtra?: Record<string, unknown>;
  } = {},
): { readonly plugin: string; readonly workspace: string } {
  const workspaces = options.workspaces ?? ["apps/*", "packages/*", "sdks/*", "plugins/*", "tooling/*"];
  const workspace = writeFixture({
    ...(options.extraFiles ?? {}),
    "package.json": json({ name: "fixture-workspace", private: true, workspaces: [...workspaces] }),
    [`sdks/${HARNESS_NAME}-plugin-sdk/package.json`]: packageJson("@agent-harness/plugin-sdk", {
      version: SDK_VERSION,
      exports: { ".": "./src/index.ts" },
    }),
    [`sdks/${HARNESS_NAME}-plugin-sdk/src/index.ts`]: "export const definePlugin = (p: unknown) => p;\nexport const Service = class {};\n",
    [`sdks/${HARNESS_NAME}-plugin-sdk/src/private.ts`]: "export const secret = 1;\n",
    "plugins/clock/package.json": packageJson("@agent-harness/plugin-clock", {
      exports: { ".": "./src/index.ts", "./System": "./src/System.ts" },
      peerDependencies: { "@agent-harness/plugin-sdk": `^${SDK_VERSION}` },
      ...(options.packageExtra ?? {}),
    }),
    "plugins/clock/plugin.json": json({
      id: "clock",
      title: "Clock",
      description: "Tells agents the time.",
      version: "0.1.0",
      category: "other",
      experimental: false,
      capabilities: [],
      entries: { System: { name: "clock-system" } },
    }),
    "plugins/clock/src/index.ts": src,
    "plugins/clock/src/System.ts": "export const clockSystem = true;\n",
  });
  return { plugin: join(workspace, "plugins", "clock"), workspace };
}

const MIXED_SIBLINGS: Files = {
  "plugins/other/package.json": pluginPackageJson("@agent-harness/plugin-other"),
  "plugins/other/src/index.ts": "export const other = true;\n",
  "packages/core/package.json": packageJson("@agent-harness/core", { exports: { ".": "./src/index.ts" } }),
  "packages/core/src/index.ts": "export const core = true;\n",
};

describe("lintPlugin in the consolidated layout", () => {
  test("accepts the Clock plugin in plugins/ with the SDK in sdks/", () => {
    const { plugin } = mixedLayoutFixture(entrySource("clock"));
    expect(lintPlugin(plugin)).toEqual([]);
    expect(lintManifest(plugin, HOST_VERSION, SDK_VERSION)).toEqual([]);
  });

  test("discovers plugins/ and sdks/ before the root workspaces list is updated", () => {
    const { plugin } = mixedLayoutFixture(entrySource("clock"), { workspaces: ["apps/*", "packages/*"] });
    expect(lintPlugin(plugin)).toEqual([]);
  });

  test.each([
    ["a deep SDK subpath", 'import { secret } from "@agent-harness/plugin-sdk/private";\nexport default secret;\n', "@agent-harness/plugin-sdk/private", false],
    ["another plugin implementation", 'import { other } from "@agent-harness/plugin-other";\nexport default other;\n', "@agent-harness/plugin-other", true],
    ["an engine implementation package", 'import { core } from "@agent-harness/core";\nexport default core;\n', "@agent-harness/core", true],
  ] as const)("refuses %s from a plugin in plugins/", (_label, src, specifier, siblings) => {
    const { plugin } = mixedLayoutFixture(src, siblings ? { extraFiles: MIXED_SIBLINGS } : {});
    const diagnostics = lintPlugin(plugin);
    expect(diagnostics.some((d) => d.file === "src/index.ts" && d.specifier === specifier), JSON.stringify(diagnostics)).toBe(true);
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
