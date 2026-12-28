import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baseline, changes, keyOf } from "../../packages/plugin-lint/src/Baseline";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

import {
  classifyFinding,
  isDeclared,
  lintEngine,
  publicEntries,
  roleOf,
  type PackageManifest,
  type WorkspacePackage,
} from "../../packages/plugin-lint/src/Engine";
import type { Finding } from "../../packages/plugin-lint/src/Types";

const ROOT = join(import.meta.dir, "..", "..");

const folderOf = (dir: string): string => dir.split("/").pop()!;

const lib = (dir: string): WorkspacePackage => ({
  dir,
  folder: folderOf(dir),
  name: `@agent-harness/${folderOf(dir)}`,
  role: "library",
  manifest: {},
});

const plugin = (folder: string): WorkspacePackage => ({
  dir: `packages/${folder}`,
  folder,
  name: `@agent-harness/${folder}`,
  role: "plugin",
  manifest: {
    exports: {
      ".": "./src/index.ts",
      "./Git": "./src/Git.ts",
      "./*": { repo: "./src/*.ts" },
    },
  },
});

const composition = (dir: string, manifest: PackageManifest = {}): WorkspacePackage => ({
  dir,
  folder: folderOf(dir),
  name: `@agent-harness/${folderOf(dir)}`,
  role: "composition",
  manifest,
});

const byFolder = (pkgs: readonly WorkspacePackage[]): ReadonlyMap<string, WorkspacePackage> => {
  const map = new Map<string, WorkspacePackage>();
  for (const pkg of pkgs) map.set(pkg.folder, pkg);
  return map;
};

const finding = (specifier: string, extra: Partial<Finding> = {}): Finding => ({
  file: "src/A.ts",
  line: 1,
  specifier,
  form: "import",
  typeOnly: false,
  computed: false,
  ...extra,
});

describe("the engine-side role model", () => {
  test("roleOf classifies packages and apps", () => {
    const cases: readonly (readonly [dir: string, role: ReturnType<typeof roleOf>])[] = [
      ["packages/core", "library"],
      ["packages/kernel", "library"],
      ["packages/plugin-sdk", "library"],
      ["packages/plugin-lint", "library"],
      ["packages/plugin-projects", "plugin"],
      ["packages/host", "composition"],
      ["apps/" + HARNESS_NAME + "-app", "composition"],
      ["apps/" + HARNESS_NAME + "-cli", "composition"],
      ["apps/" + HARNESS_NAME + "-api", "composition"],
      ["apps/" + HARNESS_NAME + "-client-sdk", "library"],
    ];
    for (const [dir, role] of cases) {
      expect({ dir, found: roleOf(dir, folderOf(dir)) }).toEqual({ dir, found: role });
    }
  });

  test("publicEntries ignores the repo-only wildcard", () => {
    expect([...publicEntries(plugin("plugin-projects").manifest)].sort()).toEqual(["", "Git"]);
  });

  test("isDeclared reads dependencies and peers", () => {
    const declared = composition("packages/host", { dependencies: { "@agent-harness/plugin-projects": "workspace:*" } });
    expect(isDeclared(declared, "plugin-projects")).toBe(true);
    expect(isDeclared(declared, "plugin-missing")).toBe(false);
    const peered = composition("packages/host", { peerDependencies: { "@agent-harness/plugin-projects": "workspace:*" } });
    expect(isDeclared(peered, "plugin-projects")).toBe(true);
  });
});

describe("the engine plugin-import policy", () => {
  const core = lib("packages/core");
  const sdk = lib("packages/plugin-sdk");
  const kernel = lib("packages/kernel");
  const projects = plugin("plugin-projects");
  const data = plugin("plugin-data");
  const host = composition("packages/host", { dependencies: { "@agent-harness/plugin-projects": "workspace:*" } });
  const undeclared = composition("apps/" + HARNESS_NAME + "-api");
  const folders = byFolder([core, sdk, kernel, projects, data, host, undeclared]);

  test("classifies every plugin import form by role", () => {
    const cases: readonly (readonly [label: string, from: WorkspacePackage, specifier: string, extra: Partial<Finding>, rules: string[]])[] = [
      ["a library importing an extracted plugin", core, "@agent-harness/plugin-clock/System", { form: "dynamic" }, ["engine-library-imports-plugin"]],
      ["a library importing a plugin", core, "@agent-harness/plugin-projects", { owner: "plugin-projects" }, ["engine-library-imports-plugin"]],
      ["a type-only library import", core, "@agent-harness/plugin-projects", { typeOnly: true, owner: "plugin-projects" }, ["engine-library-imports-plugin"]],
      ["an SDK importing a plugin", sdk, "@agent-harness/plugin-projects", { owner: "plugin-projects" }, ["engine-library-imports-plugin"]],
      ["a library re-exporting a plugin", core, "@agent-harness/plugin-projects", { form: "export", owner: "plugin-projects" }, ["engine-library-imports-plugin"]],
      ["a library relative-importing a plugin", core, "../../plugin-projects/src/Git", { resolved: join(ROOT, "packages/plugin-projects/src/Git.ts") }, ["engine-library-imports-plugin"]],
      ["an aliased deep import into a plugin", core, "@agent-harness/plugin-projects/src/Git", { resolved: join(ROOT, "packages/plugin-projects/src/Git.ts") }, ["engine-library-imports-plugin"]],
      ["a library importing a library is ignored", core, "@agent-harness/kernel", { owner: "kernel" }, []],
      ["a relative import staying inside is ignored", core, "./B", { resolved: join(ROOT, "packages/core/src/B.ts") }, []],
      ["a plugin importing a plugin is not a library violation", projects, "@agent-harness/plugin-data", { owner: "plugin-data" }, []],
      ["a composition root importing a declared public plugin", host, "@agent-harness/plugin-projects", { owner: "plugin-projects" }, []],
      ["a composition root importing a declared public subpath", host, "@agent-harness/plugin-projects/Git", { owner: "plugin-projects" }, []],
      ["an undeclared composition import", undeclared, "@agent-harness/plugin-projects", { owner: "plugin-projects" }, ["engine-composition-undeclared-plugin"]],
      ["a deep composition import", host, "@agent-harness/plugin-projects/src/Git", { owner: "plugin-projects" }, ["engine-composition-private-plugin"]],
      ["a relative composition import into a plugin", host, "../../plugin-projects/src/Git", { resolved: join(ROOT, "packages/plugin-projects/src/Git.ts") }, ["engine-composition-private-plugin"]],
      ["an undeclared deep composition import", undeclared, "@agent-harness/plugin-projects/src/Git", { owner: "plugin-projects" }, ["engine-composition-undeclared-plugin", "engine-composition-private-plugin"]],
    ];
    for (const [label, from, specifier, extra, rules] of cases) {
      const found = classifyFinding(ROOT, from, finding(specifier, extra), folders).map((d) => d.rule);
      expect({ label, found }).toEqual({ label, found: rules });
    }
  });

  test("a library violation carries the full diagnostic contract", () => {
    const [diagnostic] = classifyFinding(
      ROOT,
      core,
      finding("@agent-harness/plugin-projects", { owner: "plugin-projects", line: 7 }),
      folders,
    );
    expect(diagnostic).toEqual({
      rule: "engine-library-imports-plugin",
      file: "packages/core/src/A.ts",
      line: 7,
      specifier: "@agent-harness/plugin-projects",
      owner: "plugin-projects",
      fix: expect.any(String),
      form: "import",
    });
    expect(diagnostic!.fix.length).toBeGreaterThan(0);
  });
});

describe("the engine boundary on this checkout", () => {
  const SCAN_TIMEOUT_MS = 120_000;
  test("legacy allowances reject extra, changed and stale imports", () => {
    const row = { rule: "r", file: "a.ts", owner: "plugin-a", form: "import", specifier: "a", line: 1, fix: "remove" };
    const recorded = [keyOf(row)];
    expect(changes([{ ...row, line: 2 }], recorded)).toEqual([]);
    expect(changes([row, row], recorded)).toHaveLength(1);
    expect(changes([{ ...row, form: "dynamic" }], recorded)).toHaveLength(2);
    expect(changes([], recorded)).toHaveLength(1);
  });

  test("reports repo-relative violations and the library->plugin ceiling only shrinks", () => {
    const diagnostics = lintEngine(ROOT);

    for (const diagnostic of diagnostics) {
      expect(diagnostic.file).toMatch(/^(packages|apps)\//);
      expect(diagnostic.file).not.toContain("\\");
      expect(diagnostic.rule.length).toBeGreaterThan(0);
      expect(diagnostic.owner.length).toBeGreaterThan(0);
    }

    expect(changes(diagnostics, baseline(ROOT))).toEqual([]);
  }, SCAN_TIMEOUT_MS);
});

describe("the engine boundary without an installed plugin SDK package", () => {
  test("guards the missing SDK manifest while keeping plugin and manifest rules", () => {
    const root = mkdtempSync(join(tmpdir(), "engine-lint-"));
    try {
      mkdirSync(join(root, "packages/plugin-fixture/src"), { recursive: true });
      mkdirSync(join(root, "packages/plugin-fixture/node_modules/@agent-harness/core"), { recursive: true });
      writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture-root", version: "0.1.0" }));
      writeFileSync(
        join(root, "packages/plugin-fixture/package.json"),
        JSON.stringify({
          name: "@agent-harness/plugin-fixture",
          version: "0.1.0",
          exports: { ".": "./src/index.ts", "./*": { repo: "./src/*.ts" } },
          dependencies: { "@agent-harness/core": "workspace:*" },
        }),
      );
      writeFileSync(
        join(root, "packages/plugin-fixture/node_modules/@agent-harness/core/package.json"),
        JSON.stringify({ name: "@agent-harness/core", version: "0.1.0", exports: { ".": "./index.js" } }),
      );
      writeFileSync(join(root, "packages/plugin-fixture/node_modules/@agent-harness/core/index.js"), "export const x = 1;\n");
      writeFileSync(join(root, "packages/plugin-fixture/src/index.ts"), 'import { x } from "@agent-harness/core";\nexport { x };\n');
      const diagnostics = lintEngine(root);
      expect(diagnostics.some((d) => d.rule === "plugin-import-engine")).toBe(true);
      expect(diagnostics.some((d) => d.rule === "plugin-repo-only-export")).toBe(true);
      expect(diagnostics.some((d) => d.rule === "workspace-protocol")).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
