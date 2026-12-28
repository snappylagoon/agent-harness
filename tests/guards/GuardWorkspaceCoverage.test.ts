import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { appFolders, appNames, entryNames, libraryRoots, packageDir, packageFolders, pluginFolders, publicEntries, readPackageJson, workspaceOfFile } from "./Imports";
import { sourceFiles } from "./SourceScan";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type FixturePackage = {
  readonly path: string;
  readonly name: string;
  readonly exports?: Readonly<Record<string, string>>;
  readonly files: Readonly<Record<string, string>>;
};

const WORKSPACES = ["packages/*", "apps/*", "sdks/*", "plugins/*", "tooling/*"];

function fixture(packages: readonly FixturePackage[]): string {
  const root = mkdtempSync(join(tmpdir(), "guard-workspace-coverage-"));
  dirs.push(root);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", private: true, workspaces: WORKSPACES }));
  for (const pkg of packages) {
    const dir = join(root, pkg.path);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: pkg.name, exports: pkg.exports }));
    for (const [file, text] of Object.entries(pkg.files)) {
      const path = join(dir, file);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, text);
    }
  }
  return root;
}

const FIVE_ROOT_FIXTURE: readonly FixturePackage[] = [
  { path: "packages/core", name: "@agent-harness/core", exports: { ".": "./src/index.ts" }, files: { "src/index.ts": "// core comment\nexport const coreValue = 1;\n", "src/components/ui/Ignored.ts": "export const ignored = true;\n" } },
  { path: "apps/agent-harness-app", name: "@agent-harness/app", files: { "src/App.ts": "export const appValue = 1;\n" } },
  { path: `sdks/${HARNESS_NAME}-plugin-sdk`, name: "@agent-harness/plugin-sdk", exports: { ".": "./src/index.ts" }, files: { "src/index.ts": "export const sdk = 1;\n" } },
  { path: `sdks/${HARNESS_NAME}-client-sdk`, name: "@agent-harness/client-sdk", files: { "src/index.ts": "export const client = 1;\n" } },
  { path: "plugins/clock", name: "@agent-harness/plugin-clock", exports: { ".": "./src/index.ts", "./System": "./src/System.ts" }, files: { "src/index.ts": "export const clockValue = 1;\n", "src/System.ts": "export const systemClock = 2;\n" } },
  { path: "tooling/plugin-lint", name: "@agent-harness/plugin-lint", files: { "src/Cli.ts": "export const lint = 1;\n" } },
];

describe("guard workspace helpers cover all five workspace roots", () => {
  test("package, plugin and app helpers keep logical names and resolve real paths", () => {
    const root = fixture(FIVE_ROOT_FIXTURE);
    expect(packageFolders(root)).toEqual(["client-sdk", "core", "plugin-clock", "plugin-lint", "plugin-sdk"]);
    expect(pluginFolders(root)).toEqual(["plugin-clock"]);
    expect(appFolders(root)).toEqual(["agent-harness-app"]);
    expect(appNames(root)).toEqual(["@agent-harness/app"]);
    expect(packageDir("core", root)).toBe(resolve(root, "packages/core"));
    expect(packageDir("client-sdk", root)).toBe(resolve(root, `sdks/${HARNESS_NAME}-client-sdk`));
    expect(packageDir("plugin-sdk", root)).toBe(resolve(root, `sdks/${HARNESS_NAME}-plugin-sdk`));
    expect(packageDir("plugin-clock", root)).toBe(resolve(root, "plugins/clock"));
    expect(packageDir("plugin-lint", root)).toBe(resolve(root, "tooling/plugin-lint"));
    expect(readPackageJson("plugin-clock", root).name).toBe("@agent-harness/plugin-clock");
    expect([...publicEntries("plugin-clock", root)].sort()).toEqual(["", "System"]);
    expect([...entryNames("plugin-clock", "", root)]).toEqual(["clockValue"]);
    expect([...entryNames("plugin-clock", "System", root)]).toEqual(["systemClock"]);
    expect(libraryRoots(root)).toEqual(["packages", "plugins", "sdks", "tooling"]);
    expect(workspaceOfFile("plugins/clock/src/index.ts", root)).toBe("plugin-clock");
    expect(workspaceOfFile(`sdks/${HARNESS_NAME}-plugin-sdk/src/index.ts`, root)).toBe("plugin-sdk");
    expect(workspaceOfFile("apps/agent-harness-app/src/App.ts", root)).toBe("app");
    expect(workspaceOfFile("README.md", root)).toBeUndefined();
  });

  test("sourceFiles scans every workspace root with real paths and keeps the existing exclusions and comment blanking", () => {
    const root = fixture(FIVE_ROOT_FIXTURE);
    const files = sourceFiles(root);
    expect(files.map((file) => file.path)).toEqual([
      "apps/agent-harness-app/src/App.ts",
      "packages/core/src/index.ts",
      "plugins/clock/src/System.ts",
      "plugins/clock/src/index.ts",
      `sdks/${HARNESS_NAME}-client-sdk/src/index.ts`,
      `sdks/${HARNESS_NAME}-plugin-sdk/src/index.ts`,
      "tooling/plugin-lint/src/Cli.ts",
    ]);
    const core = files.find((file) => file.path === "packages/core/src/index.ts");
    expect(core?.code).not.toContain("core comment");
    expect(core?.code).toContain("coreValue");
  });

  test("a duplicate logical workspace across old and new roots is refused", () => {
    const root = fixture([
      { path: "packages/plugin-clock", name: "@agent-harness/plugin-clock", files: {} },
      { path: "plugins/clock", name: "@agent-harness/plugin-clock", files: {} },
    ]);
    expect(() => packageDir("plugin-clock", root)).toThrow("duplicate workspace for plugin-clock");
  });

  test("the repository keeps its existing logical names", () => {
    expect(packageFolders()).toContain("plugin-clock");
    expect(packageFolders()).not.toContain("clock");
    expect(packageFolders()).toEqual(expect.arrayContaining(["client-sdk", "plugin-lint", "plugin-sdk", "ui-sdk"]));
    expect(libraryRoots()).toEqual(expect.arrayContaining(["packages", "sdks", "tooling"]));
    expect(pluginFolders()).toHaveLength(33);
    expect(pluginFolders()).toContain("plugin-clock");
    expect(appFolders()).toContain("agent-harness-app");
  });
});
