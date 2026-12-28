import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { resolveWave7PluginSource } from "../../scripts/PluginSdkWave7Check";
import { resolveWave8PluginSource } from "../../scripts/PluginSdkWave8Check";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeText(root: string, rel: string, text: string): void {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

function workspace(packages: readonly (readonly [dir: string, name: string])[], workspaces = ["packages/*", "apps/*", "sdks/*", "plugins/*", "tooling/*"]): string {
  const root = mkdtempSync(join(tmpdir(), "plugin-sdk-plugin-paths-"));
  dirs.push(root);
  writeText(root, "package.json", JSON.stringify({ name: "fixture", private: true, workspaces }));
  for (const [dir, name] of packages) {
    writeText(root, `${dir}/package.json`, JSON.stringify({ name }));
    writeText(root, `${dir}/src/index.ts`, "export {};\n");
  }
  return root;
}

describe("plugin SDK check plugin source paths", () => {
  test.each([
    ["wave7", "relocated", "plugins/capability-sample", "capability-sample", "@agent-harness/plugin-capability-sample"],
    ["wave7", "legacy", "packages/plugin-notes-data", "notes-data", "@agent-harness/plugin-notes-data"],
    ["wave8", "relocated", "plugins/browser-tools", "browser-tools", "@agent-harness/plugin-browser-tools"],
    ["wave8", "legacy", "packages/plugin-computer-tools", "computer-tools", "@agent-harness/plugin-computer-tools"],
  ] as const)("%s resolves a %s plugin source by manifest identity", (check, _layout, dir, name, packageName) => {
    const root = workspace([[dir, packageName]]);
    const resolved = check === "wave7" ? resolveWave7PluginSource(name, join(root, "deps"), root) : resolveWave8PluginSource(name, root);
    expect(resolved).toBe(join(root, dir, "src"));
  });

  test("installed isolated plugin sources win over the workspace source", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-sdk-plugin-paths-"));
    dirs.push(root);
    const deps = join(root, "deps");
    const installed7 = join(deps, `@${HARNESS_NAME}`, "plugin-code-review", "src");
    const engine = join(root, "engine");
    const installed8 = join(engine, "node_modules", `@${HARNESS_NAME}`, "plugin-dictation", "src");
    mkdirSync(installed7, { recursive: true });
    mkdirSync(installed8, { recursive: true });
    writeFileSync(join(installed7, "index.ts"), "export {};\n");
    writeFileSync(join(installed8, "index.ts"), "export {};\n");

    expect(resolveWave7PluginSource("code-review", deps, join(root, "missing-workspace"))).toBe(installed7);
    expect(resolveWave8PluginSource("dictation", engine)).toBe(installed8);
  });

  test.each([
    ["missing", [] as readonly (readonly [dir: string, name: string])[], "missing SDK package @agent-harness/plugin-code-review"],
    ["duplicate", [
      ["packages/plugin-code-review", "@agent-harness/plugin-code-review"],
      ["plugins/code-review", "@agent-harness/plugin-code-review"],
    ] as readonly (readonly [dir: string, name: string])[], "duplicate SDK package @agent-harness/plugin-code-review"],
  ] as const)("refuses a %s workspace plugin identity when no installed source exists", (_kind, packages, message) => {
    const root = workspace(packages);
    const deps = join(root, "deps");
    expect(() => resolveWave7PluginSource("code-review", deps, root)).toThrow(message);
    expect(() => resolveWave8PluginSource("code-review", root)).toThrow(message);
  });
});
