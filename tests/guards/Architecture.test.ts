import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import {
  collectArchitectureEdges,
  compareArchitectureDiagnostics,
  lintArchitecture,
  type ArchitectureEdge,
} from "@agent-harness/plugin-lint/Architecture";
import { format } from "@agent-harness/plugin-lint/Baseline";

import { pluginLintTempDir } from "./PluginLintTemp";
import ts from "typescript-ast";
import { architectureTranscriptSource, TRANSCRIPT_ORDER_RULE } from "@agent-harness/plugin-lint/ArchitectureTranscript";

const ROOT = join(import.meta.dir, "..", "..");
const CLI = join(ROOT, "tooling", "plugin-lint", "src", "Cli.ts");
const SCOPE = "@" + HARNESS_NAME + "/";

const created: string[] = [];
afterAll(() => {
  for (const dir of created.reverse()) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

function writeFiles(root: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content, "utf8");
  }
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function packageJson(name: string, exports: Record<string, string>): string {
  return json({ name, version: "0.1.0", type: "module", private: true, exports });
}

/** A mixed five-root fixture with aliases, colliding folder names, an external package and unowned scripts. */
function architectureFixture(): string {
  const root = pluginLintTempDir("architecture-lint-");
  created.push(root);
  const write = (rel: string, content: string): void => writeFiles(root, { [rel]: content });
  const coreSource = [
    `import { clock } from "${SCOPE}plugin-clock";`,
    `import type { Healer } from "${SCOPE}plugin-clock/Healer";`,
    `export { sdk } from "${SCOPE}plugin-sdk";`,
    `const lazy = () => import("${SCOPE}ui-sdk");`,
    'import { harness } from "../../harnesses/src/index";',
    'import { alias } from "@alias/other";',
    `import { missing } from "${SCOPE}other/Missing";`,
    'import { shared } from "../../../scripts/Shared";',
    'import { ext } from "external-pkg";',
    'import { join } from "node:path";',
    "const computed = (spec: string) => import(spec);",
    "export { clock, lazy, harness, alias, missing, shared, ext, join, computed };",
    "",
  ].join("\n");
  const otherSource = [
    `import { harness } from "${SCOPE}harnesses";`,
    `import { pluginHarness } from "${SCOPE}plugin-harnesses";`,
    "export const alias = true;",
    "export const missing = true;",
    "export { harness, pluginHarness };",
    "",
  ].join("\n");
  const importCore = (name: string): string => `import { core } from "${SCOPE}core";\nexport const ${name} = core;\n`;

  writeFiles(root, {
    "package.json": json({
      name: "architecture-fixture",
      version: "1.0.0",
      private: true,
      workspaces: ["apps/*", "packages/*", "sdks/*", "plugins/*", "tooling/*"],
    }),
    "tsconfig.base.json": json({
      compilerOptions: {
        baseUrl: ".",
        paths: { "@alias/other": ["./packages/other/src/index.ts"] },
      },
    }),
    "scripts/Shared.ts": "export const shared = true;\n",
    "node_modules/external-pkg/package.json": json({
      name: "external-pkg",
      version: "1.0.0",
      exports: { ".": "./index.js" },
    }),
    "node_modules/external-pkg/index.js": "export const ext = true;\n",

    "packages/core/package.json": packageJson(`${SCOPE}core`, { ".": "./src/index.ts" }),
    "packages/core/src/index.ts": coreSource,
    "packages/other/package.json": packageJson(`${SCOPE}other`, { ".": "./src/index.ts" }),
    "packages/other/src/index.ts": otherSource,
    "packages/harnesses/package.json": packageJson(`${SCOPE}harnesses`, { ".": "./src/index.ts" }),
    "packages/harnesses/src/index.ts": "export const harness = true;\n",

    [`apps/${HARNESS_NAME}-api/package.json`]: packageJson(`${SCOPE}api`, { ".": "./src/index.ts" }),
    [`apps/${HARNESS_NAME}-api/src/index.ts`]: importCore("api"),
    [`sdks/${HARNESS_NAME}-plugin-sdk/package.json`]: packageJson(`${SCOPE}plugin-sdk`, { ".": "./src/index.ts" }),
    [`sdks/${HARNESS_NAME}-plugin-sdk/src/index.ts`]: importCore("sdk"),
    [`sdks/${HARNESS_NAME}-ui-sdk/package.json`]: packageJson(`${SCOPE}ui-sdk`, { ".": "./src/index.ts" }),
    [`sdks/${HARNESS_NAME}-ui-sdk/src/index.ts`]: importCore("ui"),
    "tooling/plugin-lint/package.json": packageJson(`${SCOPE}plugin-lint`, { ".": "./src/index.ts" }),
    "tooling/plugin-lint/src/index.ts": importCore("lint"),

    "plugins/clock/package.json": packageJson(`${SCOPE}plugin-clock`, {
      ".": "./src/index.ts",
      "./Healer": "./src/Healer.ts",
    }),
    "plugins/clock/src/index.ts": importCore("clock"),
    "plugins/clock/src/Healer.ts": "export type Healer = { readonly at: string };\n",
    "plugins/harnesses/package.json": packageJson(`${SCOPE}plugin-harnesses`, { ".": "./src/index.ts" }),
    "plugins/harnesses/src/index.ts": "export const pluginHarness = true;\n",
  });
  return root;
}

type EdgeSelector = {
  readonly from: string;
  readonly specifier: string;
  readonly form?: string;
  readonly typeOnly?: boolean;
};

function edgeOf(edges: readonly ArchitectureEdge[], selector: EdgeSelector): ArchitectureEdge {
  const matches = edges.filter((edge) =>
    edge.from.dir === selector.from
    && edge.finding.specifier === selector.specifier
    && edge.finding.form === (selector.form ?? "import")
    && edge.finding.typeOnly === (selector.typeOnly ?? false));
  expect(matches, `no edge for ${JSON.stringify(selector)}`).toHaveLength(1);
  return matches[0]!;
}

describe("architecture edge collection", () => {
  test("collects every five roots, import form and target owner once", () => {
    const root = architectureFixture();
    const edges = collectArchitectureEdges(root);
    expect(edges).toHaveLength(18);

    type Row = {
      readonly label: string;
      readonly selector: EdgeSelector;
      readonly target: string | null;
      readonly repoTarget: string | null;
    };
    const rows: readonly Row[] = [
      {
        label: "a static workspace import",
        selector: { from: "packages/core", specifier: `${SCOPE}plugin-clock` },
        target: "plugins/clock",
        repoTarget: "plugins/clock/src/index.ts",
      },
      {
        label: "a type-only workspace import",
        selector: { from: "packages/core", specifier: `${SCOPE}plugin-clock/Healer`, typeOnly: true },
        target: "plugins/clock",
        repoTarget: "plugins/clock/src/Healer.ts",
      },
      {
        label: "a re-export from a workspace package",
        selector: { from: "packages/core", specifier: `${SCOPE}plugin-sdk`, form: "export" },
        target: `sdks/${HARNESS_NAME}-plugin-sdk`,
        repoTarget: `sdks/${HARNESS_NAME}-plugin-sdk/src/index.ts`,
      },
      {
        label: "a dynamic import of a workspace package",
        selector: { from: "packages/core", specifier: `${SCOPE}ui-sdk`, form: "dynamic" },
        target: `sdks/${HARNESS_NAME}-ui-sdk`,
        repoTarget: `sdks/${HARNESS_NAME}-ui-sdk/src/index.ts`,
      },
      {
        label: "a relative cross-package import",
        selector: { from: "packages/core", specifier: "../../harnesses/src/index" },
        target: "packages/harnesses",
        repoTarget: "packages/harnesses/src/index.ts",
      },
      {
        label: "a tsconfig alias import",
        selector: { from: "packages/core", specifier: "@alias/other" },
        target: "packages/other",
        repoTarget: "packages/other/src/index.ts",
      },
      {
        label: "an unresolved named workspace subpath",
        selector: { from: "packages/core", specifier: `${SCOPE}other/Missing` },
        target: "packages/other",
        repoTarget: null,
      },
      {
        label: "an unowned script outside the workspace roots",
        selector: { from: "packages/core", specifier: "../../../scripts/Shared" },
        target: null,
        repoTarget: "scripts/Shared.ts",
      },
      {
        label: "an external installed package",
        selector: { from: "packages/core", specifier: "external-pkg" },
        target: null,
        repoTarget: "node_modules/external-pkg/index.js",
      },
      {
        label: "a Node builtin",
        selector: { from: "packages/core", specifier: "node:path" },
        target: null,
        repoTarget: null,
      },
      {
        label: "a computed dynamic import",
        selector: { from: "packages/core", specifier: "", form: "dynamic" },
        target: null,
        repoTarget: null,
      },
      {
        label: "a package whose folder name collides with a plugin folder",
        selector: { from: "packages/other", specifier: `${SCOPE}harnesses` },
        target: "packages/harnesses",
        repoTarget: "packages/harnesses/src/index.ts",
      },
      {
        label: "the plugin with the colliding folder name",
        selector: { from: "packages/other", specifier: `${SCOPE}plugin-harnesses` },
        target: "plugins/harnesses",
        repoTarget: "plugins/harnesses/src/index.ts",
      },
      {
        label: "an app source edge",
        selector: { from: `apps/${HARNESS_NAME}-api`, specifier: `${SCOPE}core` },
        target: "packages/core",
        repoTarget: "packages/core/src/index.ts",
      },
      {
        label: "a plugin source edge",
        selector: { from: "plugins/clock", specifier: `${SCOPE}core` },
        target: "packages/core",
        repoTarget: "packages/core/src/index.ts",
      },
      {
        label: "a sdk source edge",
        selector: { from: `sdks/${HARNESS_NAME}-plugin-sdk`, specifier: `${SCOPE}core` },
        target: "packages/core",
        repoTarget: "packages/core/src/index.ts",
      },
      {
        label: "a second sdk source edge",
        selector: { from: `sdks/${HARNESS_NAME}-ui-sdk`, specifier: `${SCOPE}core` },
        target: "packages/core",
        repoTarget: "packages/core/src/index.ts",
      },
      {
        label: "a tooling source edge",
        selector: { from: "tooling/plugin-lint", specifier: `${SCOPE}core` },
        target: "packages/core",
        repoTarget: "packages/core/src/index.ts",
      },
    ];

    for (const row of rows) {
      const edge = edgeOf(edges, row.selector);
      expect({
        label: row.label,
        from: edge.from.dir,
        target: edge.target?.dir ?? null,
        repoTarget: edge.repoTarget ?? null,
      }).toEqual({
        label: row.label,
        from: row.selector.from,
        target: row.target,
        repoTarget: row.repoTarget,
      });
    }

    const alias = edgeOf(edges, { from: "packages/core", specifier: "@alias/other" });
    expect(alias.finding.origin).toBe("tsconfig-path");

    const unresolved = edgeOf(edges, { from: "packages/core", specifier: `${SCOPE}other/Missing` });
    expect(unresolved.finding.resolved).toBeUndefined();
    expect(unresolved.finding.owner).toBe(`${SCOPE}other`);

    const computed = edgeOf(edges, { from: "packages/core", specifier: "", form: "dynamic" });
    expect(computed.finding.computed).toBe(true);

    expect(edges.map((edge) => edge.finding.file).every((file) => !file.includes("\\"))).toBe(true);
    expect(edges.map((edge) => edge.from.dir)).toContain("packages/core");
    expect(edges.map((edge) => edge.from.dir)).toContain("plugins/clock");
  });
});

describe("lintArchitecture policy aggregation", () => {
  test("returns deterministic diagnostics with repo-relative files and actionable fixes", () => {
    const root = architectureFixture();
    const first = lintArchitecture(root);
    const second = lintArchitecture(root);

    expect(second).toEqual(first);
    expect(first).toEqual([...first].sort(compareArchitectureDiagnostics));

    const edges = collectArchitectureEdges(root);
    for (const diagnostic of first) {
      expect(diagnostic.file).toMatch(/^(apps|packages|sdks|plugins|tooling)\//);
      expect(diagnostic.file).not.toContain("\\");
      expect(diagnostic.line).toBeGreaterThan(0);
      expect(diagnostic.rule.length).toBeGreaterThan(0);
      expect(typeof diagnostic.specifier).toBe("string");
      expect(diagnostic.owner.length).toBeGreaterThan(0);
      expect(diagnostic.fix.length).toBeGreaterThan(0);
      expect(diagnostic.form).toBeDefined();
      const source = edges.some((edge) =>
        `${edge.from.dir}/${edge.finding.file}` === diagnostic.file
        && edge.finding.line === diagnostic.line
        && edge.finding.specifier === diagnostic.specifier
        && edge.finding.form === diagnostic.form);
      expect(source, `diagnostic ${diagnostic.file}:${diagnostic.line} ${diagnostic.rule} does not match an edge`).toBe(true);
    }
  });

  test("CLI architecture report is readable, deterministic, report-only by default and strict on opt-in", () => {
    const root = architectureFixture();
    const diagnostics = [...lintArchitecture(root)].sort(compareArchitectureDiagnostics);
    expect(diagnostics.length).toBeGreaterThan(0);
    const run = (args: readonly string[]): { readonly status: number | null; readonly stdout: string } => {
      const result = spawnSync(process.execPath, [CLI, "architecture", root, ...args], {
        cwd: ROOT,
        encoding: "utf8",
        timeout: 60_000,
      });
      return { status: result.status, stdout: result.stdout };
    };

    const report = run([]);
    expect(report.status).toBe(0);
    const lines = report.stdout.trimEnd().split(/\r?\n/).filter((line) => line.length > 0);
    expect(lines.slice(0, diagnostics.length)).toEqual(diagnostics.map(format));
    expect(lines[lines.length - 1]).toBe(
      `architecture: ${diagnostics.length} finding(s) in ${new Set(diagnostics.map((d) => d.file)).size} file(s) (report-only)`,
    );

    const repeat = run([]);
    expect(repeat.status).toBe(0);
    expect(repeat.stdout).toBe(report.stdout);

    const strict = run(["--strict"]);
    expect(strict.status).toBe(diagnostics.length > 0 ? 1 : 0);
    expect(strict.stdout.replace("(strict)", "(report-only)")).toBe(report.stdout);
  });
});

describe("transcript ordering belongs to shared code", () => {
  const cases = [
    ["adapter imports a boundary under an alias", "harnesses", "src/future/Reader.ts", 'import { AiWorkBoundaryExtension as B } from "@agent-harness/agent/records/Messages";', true],
    ["adapter defines drawer grouping", "harnesses", "src/new/Harness.ts", "function foldedGroups() { return []; }", true],
    ["adapter synthesizes step records", "harnesses", "src/new/Harness.ts", 'const record = { role: "step", content: [] };', true],
    ["adapter writes step records", "harnesses", "src/new/Harness.ts", 'stepMessage(records);', true],
    ["adapter maps normalized events and text phases", "harnesses", "src/new/Reader.ts", 'const event = { signal: "model_delta", delta: { kind: "text", phase: "commentary" } };', false],
    ["shared ordering branches on a harness field", "agent", "src/harness/WorkStream.ts", 'if (view.harness === selected) order.reverse();', true],
    ["shared ordering selects commentary", "app", "src/feed/WorkBoundaries.ts", 'if (delta.phase === "commentary") order.push(delta);', true],
    ["shared ordering switches harnesses", "app", "src/feed/TurnWork.ts", 'switch (harnessId) { default: break; }', true],
    ["shared ordering aliases the harness selector", "app", "src/feed/TurnWork.ts", 'import { HarnessId as H } from "@agent-harness/core/Harnesses";', true],
    ["shared ordering switches text phases", "app", "src/feed/WorkBoundaries.ts", 'switch (delta.phase) { case "commentary": break; }', true],
    ["shared ordering uses a harness lookup table", "app", "src/feed/TurnWork.ts", 'const order = strategy[view.harness];', true],
    ["shared ordering uses a harness short-circuit", "app", "src/feed/WorkBoundaries.ts", 'view.harness === selected && order.reverse();', true],
    ["shared ordering imports an adapter", "app", "src/feed/WorkBoundaries.ts", 'import { Reader } from "@agent-harness/harnesses/new/Reader";', true],
    ["shared ordering uses event kinds", "agent", "src/harness/WorkStream.ts", 'if (delta.kind === "reasoning") order.push(delta);', false],
    ["status labels can still read text phase", "app", "src/feed/TurnStatus.ts", 'if (delta.phase === "commentary") label = "Working";', false],
    ["comments are not ordering logic", "harnesses", "src/new/Reader.ts", "// WorkDrawer and AiWorkBoundaryExtension belong to the shared layer", false],
  ] as const;
  test.each(cases)("%s", (_label, name, file, text, rejected) => {
    const pkg = { name: `${SCOPE}${name}`, dir: `packages/${name}`, folder: name, role: "library" as const, manifest: {} };
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    expect(architectureTranscriptSource(pkg, source).map((one) => one.rule)).toEqual(rejected ? [TRANSCRIPT_ORDER_RULE] : []);
  });

  test("the architecture command checks source-only ordering even when there are no imports", () => {
    const root = pluginLintTempDir("transcript-order-lint-");
    created.push(root);
    writeFiles(root, {
      "package.json": json({ private: true, workspaces: ["packages/*"] }),
      "packages/agent/package.json": packageJson(`${SCOPE}agent`, { ".": "./src/harness/WorkStream.ts" }),
      "packages/agent/src/harness/WorkStream.ts": 'if (view.harness === selected) order.reverse();',
    });
    expect(lintArchitecture(root).map((one) => one.rule)).toEqual([TRANSCRIPT_ORDER_RULE]);
  });
});
