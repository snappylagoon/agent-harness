import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { sdkBuildInputProblems } from "../../scripts/PluginSdkIsolation";
import { findSdkRoot, resolveSdkRoot, SDK_MANIFEST_NAMES } from "../../scripts/PluginSdkPaths";
import { SDK_ENTRY, sdkEntryFile, sdkPackageManifest } from "../../scripts/PluginSdkRelease";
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
  readonly source?: boolean;
};

const WORKSPACES = ["packages/*", "apps/*", "sdks/*", "plugins/*", "tooling/*"];

function fixture(packages: readonly FixturePackage[], workspaces: readonly string[] = WORKSPACES): string {
  const root = mkdtempSync(join(tmpdir(), "plugin-sdk-roots-"));
  roots.push(root);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", workspaces }));
  for (const pkg of packages) {
    const dir = join(root, pkg.path);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: pkg.name, version: pkg.version ?? "0.1.0" }));
    if (pkg.source !== false) {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "index.ts"), "export {};\n");
    }
  }
  return root;
}

describe("SDK workspace roots", () => {
  test.each([
    ["plugin", "@agent-harness/plugin-sdk"],
    ["ui", "@agent-harness/ui-sdk"],
    ["client", "@agent-harness/client-sdk"],
  ] as const)("resolve the current %s SDK root from its manifest identity", (sdk, manifestName) => {
    const root = resolveSdkRoot(sdk, ROOT);
    expect(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name).toBe(manifestName);
  });

  test("release entry and version follow the resolved plugin SDK root, not a fixed folder", () => {
    expect(resolve(ROOT, SDK_ENTRY)).toBe(sdkEntryFile(ROOT));
    const root = fixture([
      { path: "packages/ui-sdk", name: "@agent-harness/ui-sdk" },
      { path: `sdks/${HARNESS_NAME}-plugin-sdk`, name: "@agent-harness/plugin-sdk", version: "9.8.7" },
      { path: "sdks/client-folder", name: "@agent-harness/client-sdk" },
    ]);
    expect(resolveSdkRoot("plugin", root)).toBe(resolve(root, `sdks/${HARNESS_NAME}-plugin-sdk`));
    expect(resolveSdkRoot("ui", root)).toBe(resolve(root, "packages/ui-sdk"));
    expect(resolveSdkRoot("client", root)).toBe(resolve(root, "sdks/client-folder"));
    expect(sdkEntryFile(root)).toBe(resolve(root, `sdks/${HARNESS_NAME}-plugin-sdk/src/index.ts`));
    const manifest = JSON.parse(sdkPackageManifest(root)) as { name?: string; version?: string };
    expect(manifest.name).toBe("@agent-harness/plugin-sdk");
    expect(manifest.version).toBe("9.8.7");
  });

  test.each([
    ["plugin", "packages/plugin-sdk"],
    ["ui", "packages/ui-sdk"],
    ["client", `apps/${HARNESS_NAME}-client-sdk`],
  ] as const)("reject a missing %s SDK instead of using the legacy folder path", (sdk, legacyPath) => {
    const root = fixture([{ path: legacyPath, name: "@agent-harness/wrong-owner" }]);
    const result = findSdkRoot(sdk, root);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toEqual([`missing SDK package ${SDK_MANIFEST_NAMES[sdk]} in workspace .`]);
    }
    expect(() => resolveSdkRoot(sdk, root)).toThrow(SDK_MANIFEST_NAMES[sdk]);
  });

  test.each([
    ["plugin", "packages/plugin-sdk", `sdks/${HARNESS_NAME}-plugin-sdk`],
    ["ui", "packages/ui-sdk", `sdks/${HARNESS_NAME}-ui-sdk`],
    ["client", `apps/${HARNESS_NAME}-client-sdk`, `sdks/${HARNESS_NAME}-client-sdk`],
  ] as const)("reject duplicate %s SDK manifests across old and new roots", (sdk, legacyPath, relocatedPath) => {
    const root = fixture([
      { path: legacyPath, name: SDK_MANIFEST_NAMES[sdk] },
      { path: relocatedPath, name: SDK_MANIFEST_NAMES[sdk] },
    ]);
    const result = findSdkRoot(sdk, root);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toEqual([`duplicate SDK package ${SDK_MANIFEST_NAMES[sdk]} in ${[legacyPath, relocatedPath].sort().join(", ")}`]);
    }
    expect(() => resolveSdkRoot(sdk, root)).toThrow("duplicate SDK package");
  });

  test.each(["packages/plugin-data/src/DataService.ts", "plugins/clock/src/index.ts"])(
    "preserve SDK isolation by rejecting plugin implementation %s",
    (path) => {
      expect(sdkBuildInputProblems([path]).join("\n")).toContain("plugin implementation");
    },
  );

  test("preserve SDK isolation for the relocated plugin SDK source root", () => {
    expect(sdkBuildInputProblems([`sdks/${HARNESS_NAME}-plugin-sdk/src/index.ts`])).toEqual([]);
  });
});
