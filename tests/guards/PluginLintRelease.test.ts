import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  LINT_ENTRY,
  LINT_NAME,
  LINT_OUT,
  lintEntryFile,
  lintPackageManifest,
  lintRoot,
} from "../../scripts/PluginLintRelease";
import { ROOT } from "./SourceScan";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

type FixturePackage = {
  readonly path: string;
  readonly name: string;
  readonly version?: string;
};

const WORKSPACES = ["apps/*", "packages/*", "sdks/*", "plugins/*", "tooling/*"];

function fixture(packages: readonly FixturePackage[], workspaces: readonly string[] = WORKSPACES): string {
  const root = mkdtempSync(join(tmpdir(), "plugin-lint-root-"));
  roots.push(root);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", workspaces }));
  for (const pkg of packages) {
    const dir = join(root, pkg.path);
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: pkg.name, version: pkg.version ?? "0.1.0" }));
    writeFileSync(join(dir, "src", "Cli.ts"), "console.log(\"lint\");\n");
  }
  return root;
}

const manifestOf = (root: string): { name?: string; version?: string } =>
  JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name?: string; version?: string };

describe("plugin linter workspace root", () => {
  test("resolves the actual linter package and CLI by manifest identity", () => {
    const root = lintRoot(ROOT);
    expect(manifestOf(root).name).toBe(LINT_NAME);
    expect(resolve(lintEntryFile(ROOT))).toBe(resolve(ROOT, LINT_ENTRY));
    expect(lintEntryFile(ROOT)).toBe(join(root, "src", "Cli.ts"));
    expect(resolve(ROOT, LINT_OUT)).toBe(resolve(ROOT, "dist", "plugin-lint"));
    expect(JSON.parse(lintPackageManifest(ROOT))).toEqual({
      name: LINT_NAME,
      version: manifestOf(root).version,
      type: "module",
      bin: "./index.js",
    });
  });

  test.each([
    ["old packages layout", "packages/plugin-lint"],
    ["new tooling layout", "tooling/plugin-lint"],
    ["folder that does not match the manifest name", "tooling/lint-folder"],
  ] as const)("resolves the %s by manifest name", (_label, path) => {
    const root = fixture([{ path, name: LINT_NAME, version: "9.8.7" }]);
    expect(lintRoot(root)).toBe(resolve(root, path));
    expect(lintEntryFile(root)).toBe(resolve(root, path, "src", "Cli.ts"));
    expect(JSON.parse(lintPackageManifest(root))).toEqual({
      name: LINT_NAME,
      version: "9.8.7",
      type: "module",
      bin: "./index.js",
    });
  });

  test("rejects a missing linter instead of using the legacy folder path", () => {
    const root = fixture([{ path: "packages/plugin-lint", name: "@agent-harness/wrong-owner" }]);
    expect(() => lintRoot(root)).toThrow(`missing workspace package ${LINT_NAME} in workspace .`);
    expect(() => lintEntryFile(root)).toThrow(LINT_NAME);
  });

  test("rejects duplicate linter manifests across old and new roots", () => {
    const root = fixture([
      { path: "tooling/plugin-lint", name: LINT_NAME },
      { path: "packages/plugin-lint", name: LINT_NAME },
    ]);
    expect(() => lintRoot(root)).toThrow(`duplicate workspace package ${LINT_NAME} in packages/plugin-lint, tooling/plugin-lint`);
  });

  test("only resolves packages listed by the root workspace manifest", () => {
    const root = fixture([{ path: "tooling/plugin-lint", name: LINT_NAME }], ["packages/*", "apps/*"]);
    expect(() => lintRoot(root)).toThrow(`missing workspace package ${LINT_NAME}`);
  });
});
