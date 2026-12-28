import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { checkDocs } from "../../scripts/CheckDocs";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeText(root: string, rel: string, text: string): void {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "check-docs-"));
  dirs.push(root);
  writeText(root, "package.json", JSON.stringify({
    name: "fixture",
    private: true,
    workspaces: ["packages/*", "apps/*", "sdks/*", "plugins/*", "tooling/*"],
  }));
  const packages: readonly (readonly [dir: string, name: string, files: readonly string[]])[] = [
    ["packages/core", "@agent-harness/core", ["src/index.ts", "src/ErrorCodes.ts"]],
    ["apps/agent-harness-app", "@agent-harness/app", ["src/App.ts"]],
    [`sdks/${HARNESS_NAME}-plugin-sdk`, "@agent-harness/plugin-sdk", ["src/index.ts", "README.md"]],
    [`sdks/${HARNESS_NAME}-ui-sdk`, "@agent-harness/ui-sdk", ["src/Template.ts"]],
    [`sdks/${HARNESS_NAME}-client-sdk`, "@agent-harness/client-sdk", ["src/testing/index.ts"]],
    ["plugins/clock", "@agent-harness/plugin-clock", ["src/System.ts"]],
    ["packages/agent", "@agent-harness/agent", ["src/index.ts", "src/Agent.ts"]],
    ["plugins/agent", "@agent-harness/plugin-agent", ["src/index.ts", "src/PluginOnly.ts"]],
    ["tooling/plugin-lint", "@agent-harness/plugin-lint", ["src/Engine.ts"]],
  ];
  for (const [dir, name, files] of packages) {
    writeText(root, `${dir}/package.json`, JSON.stringify({ name }));
    for (const file of files) {
      writeText(root, `${dir}/${file}`, file.endsWith(".md") ? "# Fixture\n" : "export {};\n");
    }
  }
  return root;
}

describe("CheckDocs workspace path discovery", () => {
  test("resolves mixed legacy and relocated roots, explicit paths, logical short names and folder aliases", () => {
    const root = fixture();
    writeText(root, "docs/Guide.md", [
      "# Guide",
      "",
      "Explicit paths: `packages/core/src/ErrorCodes.ts`, `apps/agent-harness-app/src/App.ts`,",
      `\`sdks/${HARNESS_NAME}-plugin-sdk/src/index.ts\`, \`sdks/${HARNESS_NAME}-ui-sdk/src/Template.ts\`, `,
      `\`sdks/${HARNESS_NAME}-client-sdk/src/testing/index.ts\`, \`tooling/plugin-lint/src/Engine.ts\`, `,
      "`plugins/clock/src/System.ts`.",
      "",
      "Logical short names: `core/src/ErrorCodes.ts`, `core/ErrorCodes.ts`, `plugin-sdk/src/index.ts`,",
      "`ui-sdk/Template.ts`, `client-sdk/testing/index.ts`, `plugin-lint/src/Engine.ts`,",
      "`plugin-clock/src/System.ts`.",
      "",
      `Folder aliases: \`${HARNESS_NAME}-plugin-sdk/src/index.ts\`, \`${HARNESS_NAME}-client-sdk/src/testing/index.ts\`.`,
      "",
      `Relative link: [SDK](../sdks/${HARNESS_NAME}-plugin-sdk/README.md).`,
      "",
    ].join("\n"));

    expect(checkDocs(root)).toEqual([]);
  });

  test("reports missing paths under every root and logical short name while ignoring unknown prefixes", () => {
    const root = fixture();
    const missing = [
      "packages/core/src/missing.ts",
      "apps/agent-harness-app/src/missing.ts",
      `sdks/${HARNESS_NAME}-plugin-sdk/src/missing.ts`,
      "plugins/clock/src/missing.ts",
      "tooling/plugin-lint/src/missing.ts",
      "core/src/missing.ts",
      "plugin-sdk/src/missing.ts",
      "plugin-lint/src/missing.ts",
      "plugin-clock/src/missing.ts",
      "packages/plugin-clock/src/System.ts",
    ];
    writeText(root, "docs/Missing.md", [
      "# Missing",
      "",
      ...missing.map((path) => `Missing \`${path}\`.`),
      "Unknown prefix stays ignored: `unknown/missing.ts`.",
      "Missing link: [gone](../plugins/missing/README.md).",
      "",
    ].join("\n"));
    writeText(root, "README.md", "# Fixture\n\nMissing `tooling/plugin-lint/src/ReadmeMissing.ts`.\n");

    const problems = checkDocs(root);
    expect(problems.filter((problem) => problem.kind === "path" && problem.file === "docs/Missing.md").map((problem) => problem.text).sort()).toEqual([...missing].sort());
    expect(problems.filter((problem) => problem.file === "README.md").map((problem) => `${problem.kind}:${problem.text}`)).toEqual([
      "path:tooling/plugin-lint/src/ReadmeMissing.ts",
    ]);
    expect(problems.filter((problem) => problem.kind === "link").map((problem) => problem.text)).toEqual(["../plugins/missing/README.md"]);
    expect(problems.some((problem) => problem.text.includes("unknown/missing.ts"))).toBe(false);
  });

  test("prevents the plugin folder alias agent from hiding the engine agent package", () => {
    const root = fixture();
    writeText(root, "docs/Agent.md", [
      "# Agent",
      "",
      "Engine: `agent/src/index.ts`, `agent/Agent.ts`, `packages/agent/src/Agent.ts`.",
      "Plugin: `plugin-agent/src/index.ts`, `plugins/agent/src/PluginOnly.ts`.",
      "Wrong alias: `agent/PluginOnly.ts`.",
      "",
    ].join("\n"));

    const problems = checkDocs(root).filter((problem) => problem.kind === "path" && problem.file === "docs/Agent.md");
    expect(problems.map((problem) => problem.text)).toEqual(["agent/PluginOnly.ts"]);
  });
});
