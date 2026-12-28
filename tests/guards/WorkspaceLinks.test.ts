import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { ensureWorkspace, missingLinks, workspacePackages } from "../../scripts/EnsureWorkspace";
import { runTypechecks, typecheckTargets } from "../../scripts/TypecheckWorkspaces";

const FIVE_ROOTS = ["packages/*", "apps/*", "sdks/*", "plugins/*", "tooling/*"] as const;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function fake(names: readonly string[], linked: readonly string[], depended: readonly string[] = names): string {
  const root = mkdtempSync(join(tmpdir(), "workspace-"));
  dirs.push(root);
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "root", workspaces: ["packages/*", "apps/*"], dependencies: Object.fromEntries(depended.map((name) => [name, "workspace:*"])) }),
  );
  for (const name of names) {
    const dir = join(root, "packages", name.split("/")[1]!);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, exports: "./index.js" }));
    writeFileSync(join(dir, "index.js"), "exports.fixture = true;\n");
  }
  for (const name of linked) {
    mkdirSync(join(root, "node_modules", name.split("/")[0]!), { recursive: true });
    symlinkSync(join(root, "packages", name.split("/")[1]!), join(root, "node_modules", name), "junction");
  }
  return root;
}

describe("the workspace links", () => {
  test("every package of this repository is linked in node_modules: if one is not, run `bun install`", () => {
    expect(workspacePackages().length).toBeGreaterThan(10);
    expect(missingLinks()).toEqual([]);
  });

  test.each<[what: string, names: string[], linked: string[], missing: string[]]>([
    ["all linked", ["@x/a", "@x/b"], ["@x/a", "@x/b"], []],
    ["one added since the install", ["@x/a", "@x/b"], ["@x/a"], ["@x/b"]],
    ["none linked, listed in order", ["@x/b", "@x/a"], [], ["@x/a", "@x/b"]],
  ])("%s", (_what, names, linked, missing) => {
    expect(missingLinks(fake(names, linked))).toEqual(missing);
  });

  test("a package nothing depends on is not asked for (the app is reached through tsconfig paths)", () => {
    expect(missingLinks(fake(["@x/a", "@x/leaf"], ["@x/a"], ["@x/a"]))).toEqual([]);
  });

  test("a dependency between two packages counts, not only the root's", () => {
    const root = fake(["@x/a", "@x/b"], [], []);
    writeFileSync(join(root, "packages", "a", "package.json"), JSON.stringify({ name: "@x/a", dependencies: { "@x/b": "workspace:*" } }));
    expect(missingLinks(root)).toEqual(["@x/b"]);
  });

  test("a linked workspace still needs its own runtime dependencies", () => {
    const root = fake(["@x/store"], ["@x/store"]);
    const store = join(root, "packages", "store");
    writeFileSync(join(store, "package.json"), JSON.stringify({
      name: "@x/store", exports: "./index.js", dependencies: { "query-engine": "1.0.0" },
      optionalDependencies: { "platform-addon": "1.0.0" },
    }));
    expect(missingLinks(root)).toEqual([]);
    expect(ensureWorkspace(root, { install: false })).toEqual([`query-engine (from ${join("packages", "store")})`]);

    const local = join(store, "node_modules", "query-engine");
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, "package.json"), JSON.stringify({ name: "query-engine", version: "1.0.0" }));
    expect(ensureWorkspace(root, { install: false })).toEqual([]);
  });

  test.each(["correct", "missing", "wrong_workspace", "other_worktree", "wrong_identity"] as const)("nested consumer workspace resolution: %s", kind => {
    const root = fake(["@x/host", "@x/runner"], [], []);
    const host = join(root, "packages", "host");
    const runner = join(root, "packages", "runner");
    writeFileSync(join(host, "package.json"), JSON.stringify({ name: "@x/host", exports: "./index.js", dependencies: { "@x/runner": "workspace:*" } }));
    const slot = join(host, "node_modules", "@x", "runner");
    mkdirSync(join(host, "node_modules", "@x"), { recursive: true });
    if (kind === "correct") symlinkSync(runner, slot, "junction");
    if (kind === "wrong_workspace") symlinkSync(host, slot, "junction");
    if (kind === "other_worktree") {
      const other = fake(["@x/runner"], [], []);
      symlinkSync(join(other, "packages", "runner"), slot, "junction");
    }
    if (kind === "wrong_identity") {
      writeFileSync(join(runner, "package.json"), JSON.stringify({ name: "@x/imposter", exports: "./index.js" }));
      symlinkSync(runner, slot, "junction");
    }
    expect(missingLinks(root)).toEqual(kind === "correct" ? [] : ["@x/runner"]);
  });

  test.each(["junction", "lower_drive_letter", "other_folder_same_name"] as const)("link form: %s", kind => {
    if (kind === "lower_drive_letter" && process.platform !== "win32") return;
    const root = fake(["@x/a"], [], ["@x/a"]);
    const target = join(root, "packages", "a");
    mkdirSync(join(root, "node_modules", "@x"), { recursive: true });
    const slot = join(root, "node_modules", "@x", "a");
    if (kind === "junction") symlinkSync(target, slot, "junction");
    if (kind === "lower_drive_letter") symlinkSync(target.replace(/^[A-Z]:/, m => m.toLowerCase()), slot, "junction");
    if (kind === "other_folder_same_name") symlinkSync(join(fake(["@x/a"], [], []), "packages", "a"), slot, "junction");
    expect(missingLinks(root)).toEqual(kind === "other_folder_same_name" ? ["@x/a"] : []);
  });

  test("a folder with no package.json is not a package", () => {
    const root = fake(["@x/a"], ["@x/a"]);
    mkdirSync(join(root, "packages", "stray"), { recursive: true });
    expect(workspacePackages(root).map((one) => one.name)).toEqual(["@x/a"]);
  });
});

function rootsFixture(workspaces: readonly string[], packages: readonly (readonly [dir: string, manifest: Record<string, unknown>])[]): string {
  const root = mkdtempSync(join(tmpdir(), "workspace-"));
  dirs.push(root);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "root", private: true, workspaces }));
  for (const [dir, manifest] of packages) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, "package.json"), JSON.stringify(manifest));
  }
  return root;
}

describe("the workspace roots", () => {
  const ROOT = join(import.meta.dir, "..", "..");

  test("the repository declares all five roots", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { workspaces: string[] };
    expect(manifest.workspaces).toEqual([...FIVE_ROOTS]);
  });

  test("discovers a package from each of the five roots and skips roots that are empty or absent", () => {
    const root = rootsFixture(FIVE_ROOTS, [
      ["packages/core", { name: "@x/core" }],
      ["apps/app", { name: "@x/app" }],
      ["sdks/client", { name: "@x/client" }],
      ["plugins/clock", { name: "@x/clock" }],
      ["tooling/lint", { name: "@x/lint" }],
    ]);
    expect(workspacePackages(root).map((one) => one.name).sort()).toEqual(["@x/app", "@x/client", "@x/clock", "@x/core", "@x/lint"]);
    const sparse = rootsFixture(FIVE_ROOTS, [["apps/app", { name: "@x/app" }]]);
    expect(workspacePackages(sparse).map((one) => one.name)).toEqual(["@x/app"]);
  });

  test("finds each workspace once even when patterns overlap", () => {
    const root = rootsFixture(["packages/*", "packages/*"], [["packages/a", { name: "@x/a" }]]);
    expect(workspacePackages(root).map((one) => one.name)).toEqual(["@x/a"]);
  });
});

describe("workspace typecheck scripts", () => {
  const ROOT = join(import.meta.dir, "..", "..");

  test("the repository typecheck runs the root compiler first and then the workspace helper", () => {
    const scripts = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
    expect(scripts["typecheck"]).toBe("tsc --noEmit && bun scripts/TypecheckWorkspaces.ts");
    expect(scripts["pretypecheck"]).toBe("bun scripts/EnsureWorkspace.ts");
  });

  test("the repository covers all 61 workspace typecheck scripts exactly once, including i18n and the multi-tsc app", () => {
    const targets = typecheckTargets(ROOT);
    expect(targets.length).toBe(61);
    expect(new Set(targets.map((one) => one.dir)).size).toBe(61);
    expect(new Set(targets.map((one) => one.name)).size).toBe(61);
    const script = (dir: string): string => (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts["typecheck"]!;
    const i18n = targets.find((one) => one.name === "@agent-harness/i18n");
    expect(i18n).toBeDefined();
    expect(script(i18n!.dir)).toBe("bun scripts/Catalogs.ts check && tsc --noEmit");
    const app = targets.find((one) => relative(ROOT, one.dir).replaceAll("\\", "/") === "apps/agent-harness-app");
    expect(app).toBeDefined();
    expect(script(app!.dir)).toBe("tsc --noEmit && tsc --noEmit -p scripts && tsc --noEmit -p ../../tests/app");
  });

  test("targets skip empty roots and packages without a typecheck script", () => {
    const root = rootsFixture(FIVE_ROOTS, [
      ["packages/a", { name: "@x/a", scripts: { typecheck: "tsc --noEmit" } }],
      ["apps/b", { name: "@x/b", scripts: { typecheck: "tsc --noEmit && tsc --noEmit -p scripts" } }],
      ["sdks/c", { name: "@x/c", scripts: { test: "bun test" } }],
      ["plugins/d", { name: "@x/d", scripts: { typecheck: "tsc --noEmit" } }],
      ["tooling/e", { name: "@x/e", scripts: { typecheck: "tsc --noEmit" } }],
    ]);
    expect(typecheckTargets(root).map((one) => one.name)).toEqual(["@x/a", "@x/b", "@x/d", "@x/e"]);
    const sparse = rootsFixture(FIVE_ROOTS, [
      ["apps/b", { name: "@x/b", scripts: { typecheck: "tsc --noEmit" } }],
      ["sdks/c", { name: "@x/c", scripts: { test: "bun test" } }],
    ]);
    expect(typecheckTargets(sparse).map((one) => one.name)).toEqual(["@x/b"]);
  });

  test.each<[what: string, failed: string | null, ran: string[]]>([
    ["all pass", null, ["@x/a", "@x/b", "@x/c"]],
    ["stops at the first failure", "@x/b", ["@x/a", "@x/b"]],
  ])("%s", (_what, failed, ran) => {
    const root = rootsFixture(FIVE_ROOTS, [
      ["packages/a", { name: "@x/a", scripts: { typecheck: "tsc --noEmit" } }],
      ["apps/b", { name: "@x/b", scripts: { typecheck: "tsc --noEmit" } }],
      ["tooling/c", { name: "@x/c", scripts: { typecheck: "tsc --noEmit" } }],
    ]);
    const seen: string[] = [];
    const outcome = runTypechecks(root, { log: () => {}, run: (target) => { seen.push(target.name); return target.name === failed ? 2 : 0; } });
    expect(seen).toEqual(ran);
    expect(outcome.ok).toBe(failed === null);
    if (!outcome.ok) {
      expect([outcome.target.name, outcome.status]).toEqual([failed, 2]);
    }
  });

  test("the default runner executes each package's own typecheck script in its folder", () => {
    const root = mkdtempSync(join(tmpdir(), "workspace-"));
    dirs.push(root);
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }));
    const marker = "require('node:fs').appendFileSync('calls.txt', process.argv[2] + String.fromCharCode(10));";
    const scripts: readonly (readonly [folder: string, typecheck: string])[] = [
      ["a", "bun mark.js a && bun mark.js a2"],
      ["b", "bun mark.js b && bun fail.js"],
      ["c", "bun mark.js c"],
    ];
    for (const [folder, typecheck] of scripts) {
      const dir = join(root, "packages", folder);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `@x/${folder}`, scripts: { typecheck } }));
      writeFileSync(join(dir, "mark.js"), marker);
      writeFileSync(join(dir, "fail.js"), "process.exit(1);\n");
    }
    expect(runTypechecks(root, { log: () => {} }).ok).toBe(false);
    expect(readFileSync(join(root, "packages", "a", "calls.txt"), "utf8")).toBe("a\na2\n");
    expect(readFileSync(join(root, "packages", "b", "calls.txt"), "utf8")).toBe("b\n");
    expect(existsSync(join(root, "packages", "c", "calls.txt"))).toBe(false);
  });
});
