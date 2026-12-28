import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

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

const PARSER_FILE = resolve(Bun.resolveSync("typescript-ast", join(lintRoot(ROOT), "src", "Scan.ts"))).replaceAll("\\", "/");

function isolatedPluginFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "plugin-lint-bundle-"));
  roots.push(dir);
  const plugin = join(dir, "fixture");
  mkdirSync(join(plugin, "src"), { recursive: true });
  writeFileSync(join(plugin, "package.json"), JSON.stringify({
    name: "@agent-harness/plugin-fixture",
    version: "0.1.0",
    type: "module",
    private: true,
    exports: { ".": "./src/index.ts", "./*": "./src/*.ts" },
    peerDependencies: { "@agent-harness/plugin-sdk": "0.1.0" },
  }, null, 2));
  writeFileSync(join(plugin, "plugin.json"), JSON.stringify({
    id: "fixture",
    title: "Fixture",
    description: "A fixture plugin.",
    version: "0.1.0",
    category: "other",
    experimental: false,
    capabilities: [],
    entry: "src/index.ts",
  }, null, 2));
  writeFileSync(join(plugin, "src", "index.ts"), 'export default { name: "fixture", capabilities: [], apply() {} };\n');
  return plugin;
}

async function bundled(entrypoint: string, external: readonly string[] = []): Promise<{ readonly dir: string; readonly js: string; readonly inputs: readonly string[] }> {
  const result = await Bun.build({
    entrypoints: [entrypoint],
    target: "bun",
    format: "esm",
    minify: true,
    external: [...external],
    metafile: true,
  });
  expect(result.success, result.logs.map((log) => log.message).join("; ")).toBe(true);
  expect(result.outputs).toHaveLength(1);
  const metafile = (result as unknown as { metafile?: { inputs?: Record<string, unknown> } }).metafile;
  const dir = mkdtempSync(join(tmpdir(), "plugin-lint-bundle-"));
  roots.push(dir);
  const js = join(dir, "index.js");
  writeFileSync(js, await result.outputs[0]!.text());
  writeFileSync(join(dir, "package.json"), '{"type":"module"}\n');
  return {
    dir,
    js,
    inputs: Object.keys(metafile?.inputs ?? {}).map((path) => resolve(ROOT, path).replaceAll("\\", "/")),
  };
}

describe("bundled linter parser", () => {
  test("the lint release bundle includes typescript-ast and runs isolated without node_modules", async () => {
    const plugin = isolatedPluginFixture();
    const bundle = await bundled(lintEntryFile(ROOT));
    expect(bundle.inputs).toContain(PARSER_FILE);
    const run = spawnSync(process.execPath, [bundle.js, "plugin", plugin, "--host-version", "0.1.0", "--sdk-version", "0.1.0"], {
      cwd: bundle.dir,
      encoding: "utf8",
      timeout: 60_000,
      windowsHide: true,
    });
    expect(`${run.stdout ?? ""}${run.stderr ?? ""}`).toContain("plugin lint passed");
    expect(run.status).toBe(0);
  }, 60_000);

  test("the CLI command graph bundles typescript-ast and validates a plugin from isolated JS", async () => {
    const plugin = isolatedPluginFixture();
    const bundle = await bundled(join(ROOT, "apps", `${HARNESS_NAME}-cli`, "src", "bin.ts"), ["playwright-core"]);
    expect(bundle.inputs).toContain(PARSER_FILE);
    const run = spawnSync(process.execPath, [bundle.js, "plugin", "validate", plugin, "--host-version", "0.1.0", "--sdk-version", "0.1.0"], {
      cwd: bundle.dir,
      encoding: "utf8",
      timeout: 60_000,
      windowsHide: true,
    });
    expect(`${run.stdout ?? ""}${run.stderr ?? ""}`).toContain("no findings");
    expect(run.status).toBe(0);
  }, 60_000);
});
