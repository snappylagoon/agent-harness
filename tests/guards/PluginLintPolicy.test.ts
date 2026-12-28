import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  RULES,
  SDK_PACKAGE,
  lintConfig,
  lintExports,
  lintFindings,
  lintPlugin,
  lintVendorSdk,
  readPluginPackage,
} from "../../packages/plugin-lint/src/Plugin";
import type { PluginPackageInfo } from "../../packages/plugin-lint/src/Plugin";
import type { Finding } from "../../packages/plugin-lint/src/Types";


const pkgInfo = (overrides: Partial<PluginPackageInfo> = {}): PluginPackageInfo => ({
  name: "@agent-harness/plugin-clock",
  exports: {},
  dependencies: {},
  devDependencies: {},
  peerDependencies: { [SDK_PACKAGE]: "^0.1.0" },
  optionalDependencies: {},
  ...overrides,
});

const finding = (overrides: Partial<Finding> & { specifier: string }): Finding => ({
  file: "src/A.ts",
  line: 1,
  form: "import",
  typeOnly: false,
  computed: false,
  ...overrides,
});

describe("the plugin lint import policy", () => {
  const root = mkdtempSync(join(tmpdir(), "plugin-lint-policy-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "src", "vendor", "plugin-sdk"), { recursive: true });
  writeFileSync(join(root, "src", "vendor", "plugin-sdk", "package.json"), JSON.stringify({ name: SDK_PACKAGE, exports: { ".": "./index.js" } }));
  writeFileSync(join(root, "src", "vendor", "plugin-sdk", "index.js"), "export {};\n");
  const inside = (name: string): string => join(root, "src", name);
  const outside = (name: string): string => join(root, "..", name);

  type NegativeCase = {
    label: string;
    finding: Partial<Finding> & { specifier: string };
    pkg?: Partial<PluginPackageInfo>;
    rule: string;
    owner: string;
  };

  const negativeCases: NegativeCase[] = [
    { label: "an engine implementation package", finding: { specifier: "@agent-harness/core", owner: "@agent-harness/core" }, rule: RULES.importEngine, owner: "@agent-harness/core" },
    { label: "an engine private subpath", finding: { specifier: "@agent-harness/core/Clock", owner: "@agent-harness/core" }, rule: RULES.importEngine, owner: "@agent-harness/core" },
    { label: "a type-only re-export from an engine package", finding: { specifier: "@agent-harness/kernel", owner: "@agent-harness/kernel", form: "export", typeOnly: true }, rule: RULES.importEngine, owner: "@agent-harness/kernel" },
    { label: "a dynamic import of an engine package", finding: { specifier: "@agent-harness/sessions", owner: "@agent-harness/sessions", form: "dynamic" }, rule: RULES.importEngine, owner: "@agent-harness/sessions" },
    { label: "a side-effect import of an engine package", finding: { specifier: "@agent-harness/host", owner: "@agent-harness/host", form: "side-effect" }, rule: RULES.importEngine, owner: "@agent-harness/host" },
    { label: "another plugin implementation", finding: { specifier: "@agent-harness/plugin-tools", owner: "@agent-harness/plugin-tools" }, rule: RULES.importPlugin, owner: "@agent-harness/plugin-tools" },
    { label: "a private subpath of the public SDK", finding: { specifier: `${SDK_PACKAGE}/internal`, owner: SDK_PACKAGE }, rule: RULES.privateSubpath, owner: SDK_PACKAGE },
    { label: "a deep SDK subpath resolving into sibling source", finding: { specifier: `${SDK_PACKAGE}/internal`, owner: SDK_PACKAGE, resolved: outside("plugin-sdk-src-internal.ts") }, rule: RULES.privateSubpath, owner: SDK_PACKAGE },
    { label: "a trailing-slash SDK specifier", finding: { specifier: `${SDK_PACKAGE}/`, owner: SDK_PACKAGE }, rule: RULES.privateSubpath, owner: SDK_PACKAGE },
    { label: "an SDK specifier resolved to another engine owner", finding: { specifier: SDK_PACKAGE, owner: "@agent-harness/core" }, rule: RULES.importEngine, owner: "@agent-harness/core" },
    { label: "an SDK specifier resolved into another owner's sibling source", finding: { specifier: SDK_PACKAGE, owner: "@agent-harness/core", resolved: outside("core-src-index.ts") }, rule: RULES.importOutsideRoot, owner: "@agent-harness/core" },
    { label: "its own package by name", finding: { specifier: "@agent-harness/plugin-clock", owner: "@agent-harness/plugin-clock" }, rule: RULES.importSelf, owner: "@agent-harness/plugin-clock" },
    { label: "an undeclared SDK", finding: { specifier: SDK_PACKAGE, owner: SDK_PACKAGE, resolved: inside("vendor/plugin-sdk/index.js") }, pkg: { peerDependencies: {} }, rule: RULES.undeclaredImport, owner: SDK_PACKAGE },
    { label: "an undeclared third-party package", finding: { specifier: "left-pad", owner: "left-pad" }, rule: RULES.undeclaredImport, owner: "left-pad" },
    { label: "a dev-only package from production code", finding: { specifier: "vitest", owner: "vitest" }, pkg: { devDependencies: { vitest: "^1.0.0" } }, rule: RULES.devOnlyImport, owner: "vitest" },
    { label: "a relative escape", finding: { specifier: "../../core/src/X", resolved: outside("core-src-X.ts") }, rule: RULES.importOutsideRoot, owner: "" },
    { label: "an aliased SDK import resolving into sibling source", finding: { specifier: SDK_PACKAGE, owner: SDK_PACKAGE, resolved: outside("plugin-sdk-src-index.ts") }, rule: RULES.importOutsideRoot, owner: SDK_PACKAGE },
    { label: "an absolute machine path", finding: { specifier: "C:/core/src/X.ts" }, rule: RULES.importAbsolute, owner: "" },
    { label: "a computed module load in production", finding: { specifier: "entry", computed: true }, rule: RULES.importComputed, owner: "" },
    { label: "an unresolvable bare package", finding: { specifier: "@agent-harness/missing" }, rule: RULES.importUnresolved, owner: "@agent-harness/missing" },
    { label: "an unresolvable relative import", finding: { specifier: "./missing" }, rule: RULES.importUnresolved, owner: "" },
  ];

  test.each(negativeCases)("rejects $label", (c) => {
    const actual = lintFindings(root, pkgInfo(c.pkg), [finding(c.finding)]);
    expect(actual).toHaveLength(1);
    expect(actual[0]!.rule).toBe(c.rule);
    expect(actual[0]!.file).toBe(finding(c.finding).file);
    expect(actual[0]!.line).toBe(finding(c.finding).line);
    expect(actual[0]!.specifier).toBe(c.finding.specifier);
    expect(actual[0]!.owner).toBe(c.owner);
    expect(actual[0]!.fix).toMatch(/\S/);
  });

  type PositiveCase = {
    label: string;
    finding: Partial<Finding> & { specifier: string };
    pkg?: Partial<PluginPackageInfo>;
  };

  const positiveCases: PositiveCase[] = [
    { label: "a local helper", finding: { specifier: "./helper", resolved: inside("helper.ts") } },
    { label: "the public SDK", finding: { specifier: SDK_PACKAGE, owner: SDK_PACKAGE, resolved: inside("vendor/plugin-sdk/index.js") } },
    { label: "a type-only import of the public SDK", finding: { specifier: SDK_PACKAGE, owner: SDK_PACKAGE, typeOnly: true } },
    { label: "a side-effect import of the public SDK", finding: { specifier: SDK_PACKAGE, owner: SDK_PACKAGE, form: "side-effect" } },
    { label: "a declared third-party runtime dependency", finding: { specifier: "zod", owner: "zod" }, pkg: { dependencies: { zod: "^3.0.0" } } },
    { label: "a declared peer dependency", finding: { specifier: "@deepseek-ai/cordis", owner: "@deepseek-ai/cordis" }, pkg: { peerDependencies: { "@deepseek-ai/cordis": "^4.1.0" } } },
    { label: "a dev-only package from a test file", finding: { specifier: "vitest", owner: "vitest", file: "tests/a.test.ts" }, pkg: { devDependencies: { vitest: "^1.0.0" } } },
    { label: "a computed module load in a test file", finding: { specifier: "entry", computed: true, file: "tests/a.test.ts" } },
    { label: "a permitted built-in", finding: { specifier: "node:fs" } },
  ];

  test.each(positiveCases)("allows $label", (c) => {
    expect(lintFindings(root, pkgInfo(c.pkg), [finding(c.finding)])).toEqual([]);
  });
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempPlugin(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "plugin-lint-"));
  dirs.push(root);
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, ...path.split("/"));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
}

describe("the plugin compiler settings", () => {
  test("a self-contained tsconfig is allowed", () => {
    const root = tempPlugin({
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true }, include: ["src", "tests"] }),
    });
    expect(lintConfig(root)).toEqual([]);
  });

  test("external inheritance, an escaping alias and an escaping include are rejected", () => {
    const root = tempPlugin({
      "tsconfig.json": JSON.stringify({
        extends: "../../tsconfig.base.json",
        compilerOptions: { paths: { "@agent-harness/core": ["../../packages/core/src"] } },
        include: ["src", "../../packages/core/src"],
      }),
    });
    const found = lintConfig(root);
    expect(found.map((d) => d.rule)).toEqual([RULES.configEscape, RULES.configEscape, RULES.configEscape]);
    expect(found.map((d) => d.file)).toEqual(["tsconfig.json", "tsconfig.json", "tsconfig.json"]);
  });
});

describe("the plugin package surface", () => {
  test("existing export targets are allowed", () => {
    const root = tempPlugin({
      "package.json": JSON.stringify({
        name: "@agent-harness/plugin-clock",
        exports: { ".": "./src/index.ts", "./System": "./src/System.ts" },
      }),
      "src/index.ts": "export {};\n",
      "src/System.ts": "export {};\n",
    });
    expect(lintExports(root, readPluginPackage(root))).toEqual([]);
  });

  test("missing targets and repo-only wildcards are reported", () => {
    const root = tempPlugin({
      "package.json": JSON.stringify({
        name: "@agent-harness/plugin-clock",
        exports: { ".": { types: "./index.d.ts", default: "./index.js" }, "./*": { repo: "./src/*.ts" } },
      }),
    });
    const found = lintExports(root, readPluginPackage(root));
    expect(found.map((d) => d.rule)).toEqual([RULES.brokenTypes, RULES.missingExport, RULES.repoOnlyExport]);
    expect(found[0]!.file).toBe("package.json");
  });
});

describe("the vendored plugin SDK", () => {
  test("a valid vendored SDK is allowed", () => {
    const root = tempPlugin({
      "package.json": JSON.stringify({
        name: "@agent-harness/plugin-clock",
        devDependencies: { [SDK_PACKAGE]: "file:./vendor/plugin-sdk" },
      }),
      "vendor/plugin-sdk/package.json": JSON.stringify({
        name: SDK_PACKAGE,
        exports: { ".": { types: "./index.d.ts", default: "./index.js" } },
      }),
      "vendor/plugin-sdk/index.d.ts": "export {};\n",
      "vendor/plugin-sdk/index.js": "export {};\n",
    });
    expect(lintVendorSdk(root, readPluginPackage(root))).toEqual([]);
  });

  test("a missing or misnamed vendored SDK is rejected", () => {
    const missing = tempPlugin({
      "package.json": JSON.stringify({
        name: "@agent-harness/plugin-clock",
        devDependencies: { [SDK_PACKAGE]: "file:./vendor/plugin-sdk" },
      }),
    });
    expect(lintVendorSdk(missing, readPluginPackage(missing)).map((d) => d.rule)).toEqual([RULES.vendorSdk]);

    const misnamed = tempPlugin({
      "package.json": JSON.stringify({
        name: "@agent-harness/plugin-clock",
        devDependencies: { [SDK_PACKAGE]: "file:./vendor/plugin-sdk" },
      }),
      "vendor/plugin-sdk/package.json": JSON.stringify({ name: "@agent-harness/not-the-sdk" }),
    });
    expect(lintVendorSdk(misnamed, readPluginPackage(misnamed)).map((d) => d.rule)).toEqual([RULES.vendorSdk]);
  });
});

describe("lintPlugin composes the checks", () => {
  test("a self-contained plugin with a valid surface lints clean", () => {
    const root = tempPlugin({
      "package.json": JSON.stringify({
        name: "@agent-harness/plugin-clock",
        version: "0.1.0",
        exports: { ".": "./src/index.ts", "./System": "./src/System.ts" },
        peerDependencies: { [SDK_PACKAGE]: "^0.1.0" },
      }),
      "src/index.ts": "export const value = 1;\n",
      "src/System.ts": "export const system = true;\n",
    });
    expect(lintPlugin(root)).toEqual([]);
  });

  test("reports config escapes and missing exports together", () => {
    const root = tempPlugin({
      "package.json": JSON.stringify({
        name: "@agent-harness/plugin-clock",
        exports: { ".": "./src/index.ts" },
      }),
      "tsconfig.json": JSON.stringify({ extends: "../../tsconfig.base.json" }),
      "src/System.ts": "export const system = true;\n",
    });
    const found = lintPlugin(root);
    expect(found.map((d) => d.rule)).toEqual([RULES.configEscape, RULES.missingExport]);
  });
});
