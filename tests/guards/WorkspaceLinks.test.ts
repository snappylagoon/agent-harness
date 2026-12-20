import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ensureWorkspace, missingLinks, workspacePackages } from "../../scripts/EnsureWorkspace";

// A package added to the repository is importable by name only once `bun install` has linked it. A checkout that missed that step fails with
// "Could not resolve: @agent-harness/<name>" in a build or a test that has nothing to do with the cause: this says it first (docs/GETTING_STARTED.md).

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A repository root whose own package.json depends on the workspace packages `names` (under `packages/`), and a `node_modules` that links `linked` of them. */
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
