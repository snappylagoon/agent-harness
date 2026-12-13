import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { missingLinks, workspacePackages } from "../../scripts/EnsureWorkspace";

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
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name }));
  }
  for (const name of linked) {
    mkdirSync(join(root, "node_modules", name), { recursive: true });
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

  test("a folder with no package.json is not a package", () => {
    const root = fake(["@x/a"], ["@x/a"]);
    mkdirSync(join(root, "packages", "stray"), { recursive: true });
    expect(workspacePackages(root).map((one) => one.name)).toEqual(["@x/a"]);
  });
});
