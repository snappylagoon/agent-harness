import { describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import {
  ARCHITECTURE_PUBLIC_ENTRY_RULE,
  architecturePublicEntry,
} from "@agent-harness/plugin-lint/ArchitecturePublicEntry";
import type { ArchitectureEdge } from "@agent-harness/plugin-lint/Architecture";
import type { PackageManifest, Role, WorkspacePackage } from "@agent-harness/plugin-lint/Engine";
import type { Finding } from "@agent-harness/plugin-lint/Types";

const SCOPE = `@${HARNESS_NAME}`;
const folderOf = (dir: string): string => dir.split("/").pop()!;

const pkg = (
  dir: string,
  manifest: PackageManifest = {},
  options: { readonly name?: string; readonly role?: Role } = {},
): WorkspacePackage => ({
  dir,
  folder: folderOf(dir),
  name: options.name ?? `${SCOPE}/${folderOf(dir)}`,
  role: options.role ?? "library",
  manifest,
});

const finding = (specifier: string, extra: Partial<Finding> = {}): Finding => ({
  file: "src/A.ts",
  line: 1,
  specifier,
  form: "import",
  typeOnly: false,
  computed: false,
  ...extra,
});

const edge = (
  from: WorkspacePackage,
  target: WorkspacePackage | null,
  specifier: string,
  options: { readonly finding?: Partial<Finding>; readonly repoTarget?: string } = {},
): ArchitectureEdge => ({
  from,
  target,
  finding: finding(specifier, options.finding),
  ...(options.repoTarget === undefined ? {} : { repoTarget: options.repoTarget }),
});

const core = pkg("packages/core", {
  exports: {
    ".": "./src/index.ts",
    "./Identity": "./src/Identity.ts",
    "./*": { repo: "./src/*.ts" },
  },
});

const plain = pkg("packages/plain", {
  exports: {
    ".": "./src/index.ts",
    "./Identity": "./src/Identity.ts",
  },
});

const cond = pkg("packages/cond", {
  exports: {
    ".": "./src/index.ts",
    "./Runtime": {
      types: "./src/Runtime.d.ts",
      import: "./src/Runtime.ts",
      default: "./src/Runtime.ts",
    },
    "./TypesOnly": { types: "./src/TypesOnly.d.ts" },
    "./Cjs": { require: "./src/Cjs.ts" },
    "./Nested": { bun: { import: "./src/Nested.ts" } },
    "./NestedBlocked": { bun: { default: null }, default: "./src/NestedBlocked.ts" },
    "./Public/*": { import: "./src/*.ts" },
  },
});

const guarded = pkg("packages/guarded", {
  exports: {
    ".": "./src/index.ts",
    "./*": "./src/*.ts",
    "./Blocked": null,
  },
});

const patterned = pkg("packages/patterned", {
  exports: {
    ".": "./src/index.ts",
    "./*": "./src/*.ts",
    "./Internal/*": { repo: "./src/Internal/*.ts" },
  },
});

const app = pkg(`apps/${HARNESS_NAME}-app`, {
  exports: { ".": "./src/index.ts" },
}, { name: `${SCOPE}/app`, role: "composition" });

const cli = pkg(
  `apps/${HARNESS_NAME}-cli`,
  {
    dependencies: {
      [`${SCOPE}/core`]: "workspace:*",
      [`${SCOPE}/plain`]: "workspace:*",
      [`${SCOPE}/cond`]: "workspace:*",
      [`${SCOPE}/guarded`]: "workspace:*",
      [`${SCOPE}/patterned`]: "workspace:*",
    },
  },
  { name: `${SCOPE}/cli`, role: "composition" },
);

const undeclared = pkg(
  `apps/${HARNESS_NAME}-api`,
  { exports: { ".": "./src/index.ts" } },
  { name: `${SCOPE}/api`, role: "composition" },
);

test.each([
  ["plain", "plain", 0],
  ["plain", plain.name, 1],
  [plain.name, "plain", 1],
] as const)("target %s with dependency %s has %i findings", (name, dependency, count) => {
  const from = pkg("apps/example", { dependencies: { [dependency]: "workspace:*" } });
  expect(architecturePublicEntry(edge(from, { ...plain, name }, name))).toHaveLength(count);
});

describe("the architecture public-entry policy allows", () => {
  const positiveCases: readonly { readonly label: string; readonly edge: ArchitectureEdge }[] = [
    {
      label: "a same-package relative import",
      edge: edge(core, core, "./Identity", { repoTarget: "packages/core/src/Identity.ts" }),
    },
    {
      label: "a same-package import through its own package name",
      edge: edge(core, core, `${SCOPE}/core/Identity`, { repoTarget: "packages/core/src/Identity.ts" }),
    },
    {
      label: "a same-package tsconfig alias import",
      edge: edge(app, app, "@/Local", { repoTarget: `apps/${HARNESS_NAME}-app/src/Local.ts` }),
    },
    {
      label: "a declared external dependency",
      edge: edge(cli, null, "zod", { repoTarget: "node_modules/zod/index.js" }),
    },
    {
      label: "a builtin module",
      edge: edge(cli, null, "node:fs"),
    },
    {
      label: "a declared public package root",
      edge: edge(cli, core, `${SCOPE}/core`, { repoTarget: "packages/core/src/index.ts" }),
    },
    {
      label: "a declared public named subpath",
      edge: edge(cli, core, `${SCOPE}/core/Identity`, { repoTarget: "packages/core/src/Identity.ts" }),
    },
    {
      label: "a public re-export of a named subpath",
      edge: edge(cli, core, `${SCOPE}/core/Identity`, {
        finding: { form: "export" },
        repoTarget: "packages/core/src/Identity.ts",
      }),
    },
    {
      label: "a type-only import of a public named subpath",
      edge: edge(cli, core, `${SCOPE}/core/Identity`, {
        finding: { typeOnly: true },
        repoTarget: "packages/core/src/Identity.ts",
      }),
    },
    {
      label: "a valid conditional import/default export",
      edge: edge(cli, cond, `${SCOPE}/cond/Runtime`, { repoTarget: "packages/cond/src/Runtime.ts" }),
    },
    {
      label: "a valid nested conditional export",
      edge: edge(cli, cond, `${SCOPE}/cond/Nested`, { repoTarget: "packages/cond/src/Nested.ts" }),
    },
    {
      label: "a valid require conditional export from a require call",
      edge: edge(cli, cond, `${SCOPE}/cond/Cjs`, {
        finding: { form: "require" },
        repoTarget: "packages/cond/src/Cjs.ts",
      }),
    },
    {
      label: "a type-only import through a types-only conditional export",
      edge: edge(cli, cond, `${SCOPE}/cond/TypesOnly`, {
        finding: { typeOnly: true },
        repoTarget: "packages/cond/src/TypesOnly.d.ts",
      }),
    },
    {
      label: "a public conditional wildcard export",
      edge: edge(cli, cond, `${SCOPE}/cond/Public/Tool`, { repoTarget: "packages/cond/src/Tool.ts" }),
    },
    {
      label: "a public wildcard export that is not blocked",
      edge: edge(cli, guarded, `${SCOPE}/guarded/Allowed`, { repoTarget: "packages/guarded/src/Allowed.ts" }),
    },
    {
      label: "a broad public wildcard beside a private specific pattern",
      edge: edge(cli, patterned, `${SCOPE}/patterned/Public`, { repoTarget: "packages/patterned/src/Public.ts" }),
    },
    {
      label: "a same-package local file with no workspace target",
      edge: edge(app, null, "./Local", { repoTarget: `apps/${HARNESS_NAME}-app/src/Local.ts` }),
    },
  ];

  test.each(positiveCases)("$label", ({ edge: current }) => {
    expect(architecturePublicEntry(current)).toEqual([]);
  });
});

type ExpectedDiagnostic = {
  readonly owner: string;
  readonly fix: RegExp;
};

describe("the architecture public-entry policy rejects", () => {
  const negativeCases: readonly {
    readonly label: string;
    readonly edge: ArchitectureEdge;
    readonly expected: readonly ExpectedDiagnostic[];
  }[] = [
    {
      label: "a private subpath through a package name",
      edge: edge(cli, plain, `${SCOPE}/plain/Internal`, {
        finding: { line: 7 },
        repoTarget: "packages/plain/src/Internal.ts",
      }),
      expected: [{ owner: `${SCOPE}/plain`, fix: /public entry/ }],
    },
    {
      label: "a repo-only wildcard escape on a static import",
      edge: edge(cli, core, `${SCOPE}/core/Ids`, { repoTarget: "packages/core/src/Ids.ts" }),
      expected: [{ owner: `${SCOPE}/core`, fix: /repo-only/ }],
    },
    {
      label: "a repo-only wildcard escape on a dynamic import",
      edge: edge(cli, core, `${SCOPE}/core/Ids`, {
        finding: { form: "dynamic" },
        repoTarget: "packages/core/src/Ids.ts",
      }),
      expected: [{ owner: `${SCOPE}/core`, fix: /repo-only/ }],
    },
    {
      label: "a repo-only wildcard escape on a re-export",
      edge: edge(cli, core, `${SCOPE}/core/Ids`, {
        finding: { form: "export" },
        repoTarget: "packages/core/src/Ids.ts",
      }),
      expected: [{ owner: `${SCOPE}/core`, fix: /repo-only/ }],
    },
    {
      label: "a repo-only wildcard escape on a type-only import",
      edge: edge(cli, core, `${SCOPE}/core/Ids`, {
        finding: { typeOnly: true },
        repoTarget: "packages/core/src/Ids.ts",
      }),
      expected: [{ owner: `${SCOPE}/core`, fix: /repo-only/ }],
    },
    {
      label: "a runtime import of a types-only conditional export",
      edge: edge(cli, cond, `${SCOPE}/cond/TypesOnly`, { repoTarget: "packages/cond/src/TypesOnly.d.ts" }),
      expected: [{ owner: `${SCOPE}/cond`, fix: /public entry/ }],
    },
    {
      label: "an exact null export blocking a broader public wildcard",
      edge: edge(cli, guarded, `${SCOPE}/guarded/Blocked`, { repoTarget: "packages/guarded/src/Blocked.ts" }),
      expected: [{ owner: `${SCOPE}/guarded`, fix: /public entry/ }],
    },
    {
      label: "a specific repo-only pattern taking precedence over a broad public wildcard",
      edge: edge(cli, patterned, `${SCOPE}/patterned/Internal/Secret`, {
        repoTarget: "packages/patterned/src/Internal/Secret.ts",
      }),
      expected: [{ owner: `${SCOPE}/patterned`, fix: /repo-only/ }],
    },
    {
      label: "a nested null condition blocking an outer fallback",
      edge: edge(cli, cond, `${SCOPE}/cond/NestedBlocked`, { repoTarget: "packages/cond/src/NestedBlocked.ts" }),
      expected: [{ owner: `${SCOPE}/cond`, fix: /public entry/ }],
    },
    {
      label: "a cross-workspace relative source import",
      edge: edge(cli, core, "../../packages/core/src/Identity", {
        repoTarget: "packages/core/src/Identity.ts",
      }),
      expected: [{ owner: `${SCOPE}/core`, fix: /relative source path/ }],
    },
    {
      label: "a cross-workspace absolute source import",
      edge: edge(cli, core, "C:/repo/packages/core/src/Identity.ts", {
        repoTarget: "packages/core/src/Identity.ts",
      }),
      expected: [{ owner: `${SCOPE}/core`, fix: /absolute source path/ }],
    },
    {
      label: "an alias source import into another workspace package",
      edge: edge(cli, app, "@/Secrets/Token", {
        repoTarget: `apps/${HARNESS_NAME}-app/src/Secrets/Token.ts`,
      }),
      expected: [{ owner: `${SCOPE}/app`, fix: /alias/ }],
    },
    {
      label: "an undeclared public package import",
      edge: edge(undeclared, plain, `${SCOPE}/plain`, {
        finding: { line: 3 },
        repoTarget: "packages/plain/src/index.ts",
      }),
      expected: [{ owner: `${SCOPE}/plain`, fix: /declare .*dependencies or peerDependencies/ }],
    },
    {
      label: "an undeclared private subpath with both diagnostics",
      edge: edge(undeclared, plain, `${SCOPE}/plain/Internal`, {
        repoTarget: "packages/plain/src/Internal.ts",
      }),
      expected: [
        { owner: `${SCOPE}/plain`, fix: /declare .*dependencies or peerDependencies/ },
        { owner: `${SCOPE}/plain`, fix: /public entry/ },
      ],
    },
    {
      label: "the known CLI escape to scripts/PluginRelease on a runtime re-export",
      edge: edge(cli, null, "../../../../scripts/PluginRelease", {
        finding: { file: "src/commands/PluginPackaging.ts", line: 1, form: "export" },
        repoTarget: "scripts/PluginRelease.ts",
      }),
      expected: [{ owner: "scripts", fix: /scripts\/PluginRelease\.ts/ }],
    },
    {
      label: "the known CLI escape to scripts/PluginRelease on a type-only re-export",
      edge: edge(cli, null, "../../../../scripts/PluginRelease", {
        finding: { file: "src/commands/PluginPackaging.ts", line: 2, form: "export", typeOnly: true },
        repoTarget: "scripts/PluginRelease.ts",
      }),
      expected: [{ owner: "scripts", fix: /scripts\/PluginRelease\.ts/ }],
    },
    {
      label: "an escape to an unowned repository file",
      edge: edge(cli, null, "../../../tests/helpers/Fixture", {
        repoTarget: "tests/helpers/Fixture.ts",
      }),
      expected: [{ owner: "tests", fix: /tests\/helpers\/Fixture\.ts/ }],
    },
  ];

  test.each(negativeCases)("$label", ({ edge: current, expected }) => {
    const actual = architecturePublicEntry(current);
    expect(actual).toHaveLength(expected.length);
    for (const [index, diagnostic] of actual.entries()) {
      const want = expected[index]!;
      expect(diagnostic.rule).toBe(ARCHITECTURE_PUBLIC_ENTRY_RULE);
      expect(diagnostic.rule).toBe("architecture-public-entry");
      expect(diagnostic.file).toBe(`${current.from.dir}/${current.finding.file}`);
      expect(diagnostic.line).toBe(current.finding.line);
      expect(diagnostic.specifier).toBe(current.finding.specifier);
      expect(diagnostic.form).toBe(current.finding.form);
      expect(diagnostic.owner).toBe(want.owner);
      expect(diagnostic.fix).toMatch(want.fix);
    }
  });
});
