import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { baseline, changes, keyOf } from "@agent-harness/plugin-lint/Baseline";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

import {
  classifyFinding,
  isDeclared,
  lintEngine,
  publicEntries,
  roleOf,
  type PackageManifest,
  type WorkspacePackage,
} from "@agent-harness/plugin-lint/Engine";
import type { Finding } from "@agent-harness/plugin-lint/Types";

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

const pluginAt = (dir: string, folder: string, name = `@agent-harness/${folder}`): WorkspacePackage => ({
  dir,
  folder,
  name,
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

const byWorkspace = (pkgs: readonly WorkspacePackage[]): ReadonlyMap<string, WorkspacePackage> => {
  const map = new Map<string, WorkspacePackage>();
  for (const pkg of pkgs) map.set(pkg.dir, pkg);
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
      ["packages/core/kernel", "library"],
      ["packages/plugin-sdk", "library"],
      ["packages/plugin-lint", "library"],
      ["packages/plugin-projects", "plugin"],
      ["packages/host", "composition"],
      ["apps/" + HARNESS_NAME + "-app", "composition"],
      ["apps/" + HARNESS_NAME + "-cli", "composition"],
      ["apps/" + HARNESS_NAME + "-api", "composition"],
      ["apps/" + HARNESS_NAME + "-client-sdk", "library"],
      ["plugins/clock", "plugin"],
      ["plugins/capability-sample", "plugin"],
      [`sdks/${HARNESS_NAME}-plugin-sdk`, "library"],
      [`sdks/${HARNESS_NAME}-client-sdk`, "library"],
      [`sdks/${HARNESS_NAME}-ui-sdk`, "library"],
      ["tooling/plugin-lint", "library"],
    ];
    for (const [dir, role] of cases) {
      expect({ dir, found: roleOf(dir, folderOf(dir)) }).toEqual({ dir, found: role });
    }
  });

  test("roleOf uses package identity without breaking library folders", () => {
    const cases: readonly (readonly [dir: string, folder: string, name: string, role: ReturnType<typeof roleOf>])[] = [
      ["packages/moved-clock", "moved-clock", "@agent-harness/plugin-clock", "plugin"],
      ["packages/plugin-sdk", "plugin-sdk", "@agent-harness/plugin-sdk", "library"],
      ["tooling/plugin-lint", "plugin-lint", "@agent-harness/plugin-lint", "library"],
      [`sdks/${HARNESS_NAME}-plugin-sdk`, `${HARNESS_NAME}-plugin-sdk`, "@agent-harness/plugin-sdk", "library"],
      ["plugins/plugin-sdk", "plugin-sdk", "@agent-harness/plugin-sdk", "library"],
    ];
    for (const [dir, folder, name, role] of cases) {
      expect({ dir, found: roleOf(dir, folder, name) }).toEqual({ dir, found: role });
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
  const kernel = lib("packages/core/kernel");
  const projects = plugin("plugin-projects");
  const data = plugin("plugin-data");
  const host = composition("packages/host", { dependencies: { "@agent-harness/plugin-projects": "workspace:*" } });
  const undeclared = composition("apps/" + HARNESS_NAME + "-api");
  const folders = byWorkspace([core, sdk, kernel, projects, data, host, undeclared]);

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

  test("classifies mixed-layout plugin imports by package identity", () => {
    const clock = pluginAt("plugins/clock", "clock", "@agent-harness/plugin-clock");
    const host = composition("packages/host", { dependencies: { "@agent-harness/plugin-clock": "workspace:*" } });
    const undeclared = composition("apps/" + HARNESS_NAME + "-api");
    const core = lib("packages/core");
    const sdk = lib(`sdks/${HARNESS_NAME}-plugin-sdk`);
    const tooling = lib("tooling/plugin-lint");
    const folders = byWorkspace([clock, host, undeclared, core, sdk, tooling]);
    const clockGit = join(ROOT, "plugins/clock/src/Git.ts");

    const cases: readonly (readonly [label: string, from: WorkspacePackage, specifier: string, extra: Partial<Finding>, rules: string[]])[] = [
      ["a composition root importing the declared public root", host, "@agent-harness/plugin-clock", { owner: "@agent-harness/plugin-clock" }, []],
      ["a composition root importing a declared public subpath", host, "@agent-harness/plugin-clock/Git", { owner: "@agent-harness/plugin-clock" }, []],
      ["a composition root importing a deep private subpath", host, "@agent-harness/plugin-clock/src/Git", { owner: "@agent-harness/plugin-clock" }, ["engine-composition-private-plugin"]],
      ["a composition root relative-importing a plugins/ package", host, "../../plugins/clock/src/Git", { resolved: clockGit }, ["engine-composition-private-plugin"]],
      ["an undeclared composition import of a plugins/ package", undeclared, "@agent-harness/plugin-clock/Git", { owner: "@agent-harness/plugin-clock" }, ["engine-composition-undeclared-plugin"]],
      ["a library importing a plugins/ package", core, "@agent-harness/plugin-clock/Git", { owner: "@agent-harness/plugin-clock" }, ["engine-library-imports-plugin"]],
      ["a library relative-importing a plugins/ package", core, "../../plugins/clock/src/Git", { resolved: clockGit }, ["engine-library-imports-plugin"]],
      ["the SDK under sdks/ importing a plugins/ package", sdk, "@agent-harness/plugin-clock/Git", { owner: "@agent-harness/plugin-clock" }, ["engine-library-imports-plugin"]],
      ["tooling/plugin-lint importing a plugins/ package", tooling, "@agent-harness/plugin-clock", { owner: "@agent-harness/plugin-clock" }, ["engine-library-imports-plugin"]],
      ["a plugins/ package importing another plugin is not an engine violation", clock, "@agent-harness/plugin-data", { owner: "@agent-harness/plugin-data" }, []],
    ];
    for (const [label, from, specifier, extra, rules] of cases) {
      const found = classifyFinding(ROOT, from, finding(specifier, extra), folders).map((d) => ({ rule: d.rule, owner: d.owner }));
      expect({ label, found }).toEqual({
        label,
        found: rules.map((rule) => ({ rule, owner: "plugin-clock" })),
      });
    }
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
      expect(diagnostic.file).toMatch(/^(packages|apps|sdks|plugins|tooling)\//);
      expect(diagnostic.file).not.toContain("\\");
      expect(diagnostic.rule.length).toBeGreaterThan(0);
      expect(diagnostic.owner.length).toBeGreaterThan(0);
    }

    expect(changes(diagnostics, baseline(ROOT))).toEqual([]);
  }, SCAN_TIMEOUT_MS);
});

type EngineFixture = {
  readonly hostVersion?: string;
  readonly sdkVersion?: string;
  readonly sdkPeer?: string;
  readonly minHostVersion?: string;
};

const writeEngineFixture = (fixture: EngineFixture = {}): string => {
  const root = mkdtempSync(join(tmpdir(), "engine-lint-"));
  mkdirSync(join(root, "packages/plugin-fixture/src"), { recursive: true });
  mkdirSync(join(root, "packages/plugin-fixture/node_modules/@agent-harness/core"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture-root", version: fixture.hostVersion ?? "0.1.0" }));
  writeFileSync(
    join(root, "packages/plugin-fixture/package.json"),
    JSON.stringify({
      name: "@agent-harness/plugin-fixture",
      version: "0.1.0",
      exports: { ".": "./src/index.ts", "./*": { repo: "./src/*.ts" } },
      dependencies: { "@agent-harness/core": "workspace:*" },
      ...(fixture.sdkPeer === undefined ? {} : { peerDependencies: { "@agent-harness/plugin-sdk": fixture.sdkPeer } }),
    }),
  );
  if (fixture.minHostVersion !== undefined) {
    writeFileSync(
      join(root, "packages/plugin-fixture/plugin.json"),
      JSON.stringify({
        id: "fixture",
        title: "Fixture",
        description: "A fixture.",
        version: "0.1.0",
        min_host_version: fixture.minHostVersion,
      }),
    );
  }
  writeFileSync(
    join(root, "packages/plugin-fixture/node_modules/@agent-harness/core/package.json"),
    JSON.stringify({ name: "@agent-harness/core", version: "0.1.0", exports: { ".": "./index.js" } }),
  );
  writeFileSync(join(root, "packages/plugin-fixture/node_modules/@agent-harness/core/index.js"), "export const x = 1;\n");
  writeFileSync(join(root, "packages/plugin-fixture/src/index.ts"), 'import { x } from "@agent-harness/core";\nexport { x };\n');
  if (fixture.sdkVersion !== undefined) {
    mkdirSync(join(root, "packages/plugin-sdk/src"), { recursive: true });
    writeFileSync(
      join(root, "packages/plugin-sdk/package.json"),
      JSON.stringify({ name: "@agent-harness/plugin-sdk", version: fixture.sdkVersion, exports: { ".": "./src/index.ts" } }),
    );
    writeFileSync(join(root, "packages/plugin-sdk/src/index.ts"), "export const sdk = true;\n");
  }
  return root;
};

const inspectFixture = (fixture: EngineFixture = {}) => {
  const root = writeEngineFixture(fixture);
  try {
    return lintEngine(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

describe("the engine boundary without an installed plugin SDK package", () => {
  test("guards the missing SDK manifest while keeping plugin and manifest rules", () => {
    const diagnostics = inspectFixture();
    expect(diagnostics.some((d) => d.rule === "plugin-import-engine")).toBe(true);
    expect(diagnostics.some((d) => d.rule === "plugin-repo-only-export")).toBe(true);
    expect(diagnostics.some((d) => d.rule === "workspace-protocol")).toBe(true);
    expect(diagnostics.some((d) => d.rule === "sdk-peer-incompatible")).toBe(false);
  });

  test.each([
    ["without a declared SDK peer", {}, false],
    ["with a declared SDK peer", { sdkPeer: "^0.1.0" }, true],
  ] as const)("the absent SDK %s never substitutes the host version", (_label, peer, diagnosed) => {
    const diagnostics = inspectFixture({ ...peer, minHostVersion: "9.9.9" });
    expect(diagnostics.filter((d) => d.rule === "sdk-peer-incompatible").map((d) => d.specifier)).toEqual(diagnosed ? ["^0.1.0"] : []);
    if (diagnosed) {
      const [peerDiagnostic] = diagnostics.filter((d) => d.rule === "sdk-peer-incompatible");
      expect(peerDiagnostic!.fix).toContain("no @agent-harness/plugin-sdk package is available");
    }
    expect(diagnostics.some((d) => d.rule === "host-too-old")).toBe(true);
    expect(diagnostics.some((d) => d.rule === "plugin-import-engine")).toBe(true);
  });

  test.each([
    ["a peer accepting the divergent SDK version", "^2.0.0", false],
    ["a peer accepting only the host version", "^1.0.0", true],
  ] as const)("a present SDK is checked instead of the host version: %s", (_label, sdkPeer, diagnosed) => {
    const diagnostics = inspectFixture({ hostVersion: "1.0.0", sdkVersion: "2.0.0", sdkPeer });
    expect(diagnostics.filter((d) => d.rule === "sdk-peer-incompatible").map((d) => d.specifier)).toEqual(diagnosed ? [sdkPeer] : []);
    if (diagnosed) {
      const [peerDiagnostic] = diagnostics.filter((d) => d.rule === "sdk-peer-incompatible");
      expect(peerDiagnostic!.fix).toContain("SDK version 2.0.0");
    }
  });

  test("host minima still use the host version when the SDK differs", () => {
    const diagnostics = inspectFixture({ hostVersion: "1.0.0", sdkVersion: "2.0.0", sdkPeer: "^2.0.0", minHostVersion: "2.0.0" });
    expect(diagnostics.some((d) => d.rule === "host-too-old" && d.specifier === "2.0.0")).toBe(true);
    expect(diagnostics.some((d) => d.rule === "sdk-peer-incompatible")).toBe(false);
  });
});

const writeMixedLayoutFixture = (
  workspaces: readonly string[] = ["apps/*", "packages/*", "sdks/*", "plugins/*", "tooling/*"],
): string => {
  const root = mkdtempSync(join(tmpdir(), "engine-lint-mixed-"));
  const write = (rel: string, content: string): void => {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const writeJson = (rel: string, value: unknown): void => write(rel, JSON.stringify(value));
  writeJson("package.json", { name: "fixture-root", version: "1.0.0", private: true, workspaces });
  writeJson(`sdks/${HARNESS_NAME}-plugin-sdk/package.json`, {
    name: "@agent-harness/plugin-sdk",
    version: "2.0.0",
    exports: { ".": "./src/index.ts" },
  });
  write(
    `sdks/${HARNESS_NAME}-plugin-sdk/src/index.ts`,
    'import { clockSystem } from "@agent-harness/plugin-clock/System";\nexport const definePlugin = <T>(p: T) => p;\nexport const sdkKnows = clockSystem;\n',
  );
  writeJson("plugins/clock/package.json", {
    name: "@agent-harness/plugin-clock",
    version: "0.1.0",
    type: "module",
    exports: { ".": "./src/index.ts", "./System": "./src/System.ts" },
    peerDependencies: { "@agent-harness/plugin-sdk": "^2.0.0" },
  });
  writeJson("plugins/clock/plugin.json", {
    id: "clock",
    title: "Clock",
    description: "Tells agents the time.",
    version: "0.1.0",
    category: "other",
    experimental: false,
    capabilities: [],
    entries: { System: { name: "clock-system" } },
  });
  write(
    "plugins/clock/src/index.ts",
    'import { definePlugin } from "@agent-harness/plugin-sdk";\nexport default definePlugin({ name: "clock", capabilities: [], apply() {} });\n',
  );
  write("plugins/clock/src/System.ts", "export const clockSystem = true;\n");
  writeJson("packages/host/package.json", {
    name: "@agent-harness/host",
    version: "0.1.0",
    dependencies: { "@agent-harness/plugin-clock": "workspace:*" },
  });
  write(
    "packages/host/src/index.ts",
    'import { clockSystem } from "@agent-harness/plugin-clock/System";\nimport { clockSystem as deep } from "@agent-harness/plugin-clock/src/System";\nexport { clockSystem, deep };\n',
  );
  writeJson("packages/core/package.json", { name: "@agent-harness/core", version: "0.1.0" });
  write(
    "packages/core/src/index.ts",
    'import { clockSystem } from "@agent-harness/plugin-clock/System";\nexport { clockSystem };\n',
  );
  writeJson("tooling/plugin-lint/package.json", { name: "@agent-harness/plugin-lint", version: "0.1.0" });
  write(
    "tooling/plugin-lint/src/index.ts",
    'import { clockSystem } from "@agent-harness/plugin-clock";\nexport { clockSystem };\n',
  );
  return root;
};

describe("the engine boundary on a mixed legacy and consolidated layout", () => {
  test.each([
    ["full workspaces", ["apps/*", "packages/*", "sdks/*", "plugins/*", "tooling/*"]],
    ["legacy workspaces before the root list is updated", ["apps/*", "packages/*"]],
  ] as const)("discovers plugins/, sdks/ and tooling/ with %s", (_label, workspaces) => {
    const root = writeMixedLayoutFixture(workspaces);
    try {
      const diagnostics = lintEngine(root);
      expect(
        diagnostics.map((d) => `${d.file}:${d.rule}:${d.specifier}:${d.owner}`).sort(),
      ).toEqual([
        "packages/core/src/index.ts:engine-library-imports-plugin:@agent-harness/plugin-clock/System:plugin-clock",
        "packages/host/src/index.ts:engine-composition-private-plugin:@agent-harness/plugin-clock/src/System:plugin-clock",
        `sdks/${HARNESS_NAME}-plugin-sdk/src/index.ts:engine-library-imports-plugin:@agent-harness/plugin-clock/System:plugin-clock`,
        "tooling/plugin-lint/src/index.ts:engine-library-imports-plugin:@agent-harness/plugin-clock:plugin-clock",
      ].sort());
      expect(diagnostics.some((d) => d.rule === "sdk-peer-incompatible")).toBe(false);
      expect(diagnostics.some((d) => d.file.startsWith("plugins/clock/"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the engine package identity collisions", () => {
  const engineHarnesses = lib("packages/harnesses");
  const pluginHarnesses = pluginAt("plugins/harnesses", "harnesses", "@agent-harness/plugin-harnesses");
  const engineStorage = lib("packages/storage");
  const pluginStorage = pluginAt("plugins/storage", "storage", "@agent-harness/plugin-storage");
  const host = composition("packages/host", {
    dependencies: {
      "@agent-harness/harnesses": "workspace:*",
      "@agent-harness/storage": "workspace:*",
      "@agent-harness/plugin-harnesses": "workspace:*",
      "@agent-harness/plugin-storage": "workspace:*",
    },
  });
  const packages = [engineHarnesses, pluginHarnesses, engineStorage, pluginStorage, host];
  const lookupOrders = [
    ["packages before plugins", byWorkspace(packages)],
    ["plugins before packages", byWorkspace([...packages].reverse())],
  ] as const;

  test("canonical identities, not folder names, resolve colliding harnesses and storage packages in either order", () => {
    type Row = readonly [label: string, from: WorkspacePackage, specifier: string, extra: Partial<Finding>, rules: readonly string[]];
    const cases: readonly Row[] = [
      ["relative import inside packages/harnesses", engineHarnesses, "./Helper", { resolved: join(ROOT, "packages/harnesses/src/Helper.ts") }, []],
      ["package import inside packages/harnesses", engineHarnesses, "@agent-harness/harnesses", { owner: "@agent-harness/harnesses" }, []],
      ["relative import inside packages/storage", engineStorage, "./Helper", { resolved: join(ROOT, "packages/storage/src/Helper.ts") }, []],
      ["composition importing the harnesses library", host, "@agent-harness/harnesses", { owner: "@agent-harness/harnesses" }, []],
      ["composition importing the storage library", host, "@agent-harness/storage", { owner: "@agent-harness/storage" }, []],
      ["composition importing declared plugin-harnesses", host, "@agent-harness/plugin-harnesses", { owner: "@agent-harness/plugin-harnesses" }, []],
      ["composition private plugin-harnesses subpath", host, "@agent-harness/plugin-harnesses/src/X", { owner: "@agent-harness/plugin-harnesses" }, ["engine-composition-private-plugin:plugin-harnesses"]],
      ["library importing plugin-harnesses", engineHarnesses, "@agent-harness/plugin-harnesses", { owner: "@agent-harness/plugin-harnesses" }, ["engine-library-imports-plugin:plugin-harnesses"]],
      ["library importing plugin-storage", engineStorage, "@agent-harness/plugin-storage", { owner: "@agent-harness/plugin-storage" }, ["engine-library-imports-plugin:plugin-storage"]],
      ["library relative-importing relocated plugin-storage", engineStorage, "../../plugins/storage/src/Storage", { resolved: join(ROOT, "plugins/storage/src/Storage.ts") }, ["engine-library-imports-plugin:plugin-storage"]],
    ];
    for (const [order, lookup] of lookupOrders) {
      for (const [label, from, specifier, extra, rules] of cases) {
        const found = classifyFinding(ROOT, from, finding(specifier, extra), lookup).map((d) => `${d.rule}:${d.owner}`);
        expect({ order, label, found }).toEqual({ order, label, found: [...rules] });
      }
    }
  });

  test("lintEngine keeps colliding engine libraries separate from same-named plugins", () => {
    const root = mkdtempSync(join(tmpdir(), "engine-lint-collision-"));
    try {
      const write = (rel: string, content: string): void => {
        const file = join(root, rel);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, content);
      };
      const writeJson = (rel: string, value: unknown): void => write(rel, JSON.stringify(value));
      writeJson("package.json", { name: "fixture-root", version: "1.0.0", private: true, workspaces: ["apps/*", "packages/*", "sdks/*", "plugins/*", "tooling/*"] });
      writeJson("packages/harnesses/package.json", { name: "@agent-harness/harnesses", version: "0.1.0", exports: { ".": "./src/index.ts" } });
      write("packages/harnesses/src/Helper.ts", "export const helper = true;\n");
      write("packages/harnesses/src/index.ts", 'import { helper } from "./Helper";\nimport { storage } from "@agent-harness/storage";\nimport { pluginHarnesses } from "@agent-harness/plugin-harnesses";\nexport const harness = helper; export { storage, pluginHarnesses };\n');
      writeJson("packages/storage/package.json", { name: "@agent-harness/storage", version: "0.1.0", exports: { ".": "./src/index.ts" } });
      write("packages/storage/src/Helper.ts", "export const helper = true;\n");
      write("packages/storage/src/index.ts", 'import { helper } from "./Helper";\nimport { pluginStorage } from "@agent-harness/plugin-storage/Storage";\nexport const storage = helper; export { pluginStorage };\n');
      writeJson("plugins/harnesses/package.json", { name: "@agent-harness/plugin-harnesses", version: "0.1.0", type: "module", exports: { ".": "./src/index.ts" }, peerDependencies: { "@agent-harness/plugin-sdk": "^0.1.0" } });
      writeJson("plugins/harnesses/plugin.json", { id: "harnesses", title: "Harnesses", description: "fixture", version: "0.1.0", category: "other", experimental: false, capabilities: [], entries: { Main: { name: "harness" } } });
      write("plugins/harnesses/src/index.ts", "export const pluginHarnesses = true;\n");
      writeJson("plugins/storage/package.json", { name: "@agent-harness/plugin-storage", version: "0.1.0", type: "module", exports: { ".": "./src/index.ts", "./Storage": "./src/Storage.ts" }, peerDependencies: { "@agent-harness/plugin-sdk": "^0.1.0" } });
      writeJson("plugins/storage/plugin.json", { id: "storage", title: "Storage", description: "fixture", version: "0.1.0", category: "other", experimental: false, capabilities: [], entries: { Storage: { name: "storage" } } });
      write("plugins/storage/src/Storage.ts", "export const pluginStorage = true;\n");
      write("plugins/storage/src/index.ts", "export const storage = true;\n");

      const engineDiagnostics = lintEngine(root)
        .filter((d) => d.rule.startsWith("engine-"))
        .map((d) => `${d.file}:${d.rule}:${d.specifier}:${d.owner}`)
        .sort();
      expect(engineDiagnostics).toEqual([
        "packages/harnesses/src/index.ts:engine-library-imports-plugin:@agent-harness/plugin-harnesses:plugin-harnesses",
        "packages/storage/src/index.ts:engine-library-imports-plugin:@agent-harness/plugin-storage/Storage:plugin-storage",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
