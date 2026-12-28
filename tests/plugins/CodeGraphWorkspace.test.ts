import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  discoverWorkspacePackages,
  resolveImportSpecifier,
} from "../../packages/plugin-code-graph/src/store/Resolver";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function writeText(root: string, rel: string, content: string): void {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content, "utf8");
}

function writeJson(root: string, rel: string, value: unknown): void {
  writeText(root, rel, `${JSON.stringify(value, null, 2)}\n`);
}

function writePackage(root: string, rel: string, manifest: unknown, files: Record<string, string> = {}): void {
  writeJson(root, `${rel}/package.json`, manifest);
  for (const [file, content] of Object.entries(files)) {
    writeText(root, `${rel}/${file}`, content);
  }
}

describe("code graph workspace package discovery", () => {
  test("discovers packages across a mixed legacy and consolidated layout", () => {
    const root = makeTempDir("cg-workspace-mixed-");
    writeJson(root, "package.json", {
      name: "fixture",
      private: true,
      workspaces: ["packages/*", "apps/*", "sdks/*", "plugins/*", "tooling/*"],
    });
    writePackage(
      root,
      "packages/core",
      { name: "@x/core", exports: { ".": "./src/index.ts", "./Feature": "./src/Feature.ts" } },
      { "src/index.ts": "export {};\n", "src/Feature.ts": "export {};\n" },
    );
    writePackage(
      root,
      "apps/web",
      { name: "@x/web", main: "./src/main.ts", exports: { ".": "./src/main.ts" } },
      { "src/main.ts": "export {};\n" },
    );
    writePackage(
      root,
      "sdks/client",
      {
        name: "@x/client",
        exports: {
          ".": { types: "./src/index.ts", default: "./src/index.ts" },
          "./Api": "./src/Api.ts",
        },
      },
      { "src/index.ts": "export {};\n", "src/Api.ts": "export {};\n" },
    );
    writePackage(
      root,
      "plugins/clock",
      {
        name: "@x/clock",
        exports: {
          ".": "./src/index.ts",
          "./System": "./src/System.ts",
          "./*": { repo: "./src/*.ts" },
        },
      },
      { "src/index.ts": "export {};\n", "src/System.ts": "export {};\n" },
    );
    writePackage(root, "tooling/lint", { name: "@x/lint" }, { "src/index.ts": "export {};\n" });

    const packages = discoverWorkspacePackages(root);
    expect([...packages.entries()].sort()).toEqual([
      ["@x/client", "sdks/client/src/index.ts"],
      ["@x/client/Api", "sdks/client/src/Api.ts"],
      ["@x/clock", "plugins/clock/src/index.ts"],
      ["@x/clock/System", "plugins/clock/src/System.ts"],
      ["@x/core", "packages/core/src/index.ts"],
      ["@x/core/Feature", "packages/core/src/Feature.ts"],
      ["@x/lint", "tooling/lint/src/index.ts"],
      ["@x/web", "apps/web/src/main.ts"],
    ]);

    const knownFiles = new Set(["sdks/client/src/index.ts", "plugins/clock/src/System.ts"]);
    expect(
      resolveImportSpecifier("sdks/client/src/index.ts", "@x/clock/System", knownFiles, packages),
    ).toBe("plugins/clock/src/System.ts");
  });

  test("reads object-form workspace patterns, de-duplicates overlaps, and skips roots not declared", () => {
    const root = makeTempDir("cg-workspace-object-");
    writeJson(root, "package.json", {
      name: "fixture",
      private: true,
      workspaces: { packages: ["packages/*", "plugins/*", "plugins/*"] },
    });
    writePackage(root, "packages/a", { name: "@x/a" }, { "src/index.ts": "export {};\n" });
    writePackage(root, "plugins/b", { name: "@x/b" }, { "src/index.ts": "export {};\n" });
    writePackage(root, "sdks/undeclared", { name: "@x/undeclared" }, { "src/index.ts": "export {};\n" });

    expect([...discoverWorkspacePackages(root).keys()].sort()).toEqual(["@x/a", "@x/b"]);
  });

  test.each([
    ["a missing package.json", null],
    ["a package.json without workspaces", { name: "legacy" }],
    ["malformed package.json", "{not json"],
    ["legacy workspaces patterns", { name: "legacy", private: true, workspaces: ["packages/*", "apps/*"] }],
  ] as const)("keeps the packages/apps fallback for %s", (_label, manifest) => {
    const root = makeTempDir("cg-workspace-legacy-");
    if (typeof manifest === "string") {
      writeText(root, "package.json", manifest);
    } else if (manifest !== null) {
      writeJson(root, "package.json", manifest);
    }
    writePackage(root, "packages/old", { name: "@x/old" }, { "src/index.ts": "export {};\n" });
    writePackage(root, "apps/legacy", { name: "@x/legacy" }, { "src/index.ts": "export {};\n" });
    writePackage(root, "sdks/new", { name: "@x/new" }, { "src/index.ts": "export {};\n" });

    expect([...discoverWorkspacePackages(root).keys()].sort()).toEqual(["@x/legacy", "@x/old"]);
  });

  test("respects project boundaries for patterns, symlinks, and export targets", () => {
    const work = makeTempDir("cg-workspace-boundary-");
    const root = join(work, "repo");
    const outside = join(work, "outside");
    mkdirSync(root, { recursive: true });
    writeJson(root, "package.json", {
      name: "fixture",
      private: true,
      workspaces: [
        "packages/*",
        "plugins/*",
        "../outside/*",
        `${outside.replaceAll("\\", "/")}/*`,
        "node_modules/*",
        "packages/**",
        "**/*",
        "packages/*/nested",
      ],
    });
    writePackage(root, "packages/inside", { name: "@x/inside" }, { "src/index.ts": "export {};\n" });
    writePackage(
      root,
      "packages/tricky",
      {
        name: "@x/tricky",
        exports: { ".": "./src/index.ts", "./Escape": "../../../outside/outside-pkg/src/index.ts" },
      },
      { "src/index.ts": "export {};\n" },
    );
    writePackage(outside, "outside-pkg", { name: "@x/outside" }, { "src/index.ts": "export {};\n" });
    writePackage(root, "node_modules/dep", { name: "@x/dep" }, { "src/index.ts": "export {};\n" });
    writePackage(root, "packages/deep/nested/pkg", { name: "@x/nested" }, { "src/index.ts": "export {};\n" });

    const outsidePlugins = join(outside, "plugins");
    writePackage(outsidePlugins, "escape", { name: "@x/escape" }, { "src/index.ts": "export {};\n" });
    try {
      symlinkSync(outsidePlugins, join(root, "plugins"), "junction");
    } catch {
      // A platform that refuses directory links still exercises the path-pattern boundaries.
    }

    expect([...discoverWorkspacePackages(root).keys()].sort()).toEqual(["@x/inside", "@x/tricky"]);
  });
});
