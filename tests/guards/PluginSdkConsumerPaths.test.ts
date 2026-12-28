import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveSdkConsumers, SDK_CONSUMERS, type SdkConsumer } from "../../scripts/PluginSdkTypesCheck";
import { pluginFolders } from "./Imports";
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
  readonly source?: boolean;
};

const WORKSPACES = ["packages/*", "apps/*", "sdks/*", "plugins/*", "tooling/*"];

function fixture(packages: readonly FixturePackage[], workspaces: readonly string[] = WORKSPACES): string {
  const root = mkdtempSync(join(tmpdir(), "plugin-sdk-consumer-paths-"));
  roots.push(root);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", workspaces }));
  for (const pkg of packages) {
    const dir = join(root, pkg.path);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: pkg.name }));
    if (pkg.source !== false) {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "index.ts"), "export {};\n");
    }
  }
  return root;
}

const a: SdkConsumer = { name: "a", packageName: "@agent-harness/plugin-a" };
const b: SdkConsumer = { name: "b", packageName: "@agent-harness/plugin-b" };

describe("isolated plugin SDK consumer paths", () => {
  test("cover all 33 official plugins once and resolve them by manifest identity", () => {
    expect(SDK_CONSUMERS).toHaveLength(33);
    expect(SDK_CONSUMERS.map((consumer) => `plugin-${consumer.name}`).sort()).toEqual(pluginFolders().sort());
    for (const consumer of SDK_CONSUMERS) {
      expect(consumer.packageName).toBe(`@agent-harness/plugin-${consumer.name}`);
    }
    const result = resolveSdkConsumers(ROOT);
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.consumers).toHaveLength(33);
  });

  test("resolve a mixed old and new layout by manifest name, not folder name", () => {
    const root = fixture([
      { path: "packages/plugin-a", name: "@agent-harness/plugin-a" },
      { path: "plugins/moved-b", name: "@agent-harness/plugin-b" },
      { path: "packages/unrelated", name: "@agent-harness/other" },
    ]);
    const result = resolveSdkConsumers(root, [a, b]);
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.consumers.map((consumer) => [consumer.name, consumer.source])).toEqual([
      ["a", "packages/plugin-a/src"],
      ["b", "plugins/moved-b/src"],
    ]);
  });

  test.each<[string, readonly FixturePackage[], string]>([
    [
      "missing package manifest",
      [{ path: "packages/plugin-a", name: "@agent-harness/plugin-a" }],
      "missing consumer package @agent-harness/plugin-b (b)",
    ],
    [
      "missing source folder",
      [
        { path: "plugins/a", name: "@agent-harness/plugin-a", source: false },
        { path: "plugins/b", name: "@agent-harness/plugin-b" },
      ],
      "missing consumer source plugins/a/src (a, @agent-harness/plugin-a)",
    ],
  ])("reject %s", (_what, packages, problem) => {
    const result = resolveSdkConsumers(fixture(packages), [a, b]);
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([problem]);
  });

  test("reject one manifest identity found under both old and new workspace roots", () => {
    const root = fixture([
      { path: "packages/plugin-a", name: "@agent-harness/plugin-a" },
      { path: "plugins/a", name: "@agent-harness/plugin-a" },
    ]);
    const result = resolveSdkConsumers(root, [a]);
    expect(result.ok).toBe(false);
    expect(result.consumers).toEqual([]);
    expect(result.problems).toEqual(["duplicate consumer package @agent-harness/plugin-a (a) in packages/plugin-a, plugins/a"]);
  });

  test.each<[string, readonly SdkConsumer[], string]>([
    ["duplicate consumer name", [a, { name: "a", packageName: "@agent-harness/plugin-other" }], "duplicate consumer name a"],
    ["duplicate consumer package", [a, { name: "other", packageName: "@agent-harness/plugin-a" }], "duplicate consumer package @agent-harness/plugin-a"],
  ])("reject a %s declaration", (_what, consumers, problem) => {
    const root = fixture([
      { path: "packages/plugin-a", name: "@agent-harness/plugin-a" },
      { path: "packages/plugin-other", name: "@agent-harness/plugin-other" },
    ]);
    const result = resolveSdkConsumers(root, consumers);
    expect(result.ok).toBe(false);
    expect(result.consumers).toEqual([]);
    expect(result.problems).toEqual([problem]);
  });

  test("only resolve packages listed by the root workspace manifest", () => {
    const root = fixture([{ path: "plugins/a", name: "@agent-harness/plugin-a" }], ["packages/*"]);
    const result = resolveSdkConsumers(root, [a]);
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual(["missing consumer package @agent-harness/plugin-a (a)"]);
  });
});
