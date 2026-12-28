import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { workspacePackages } from "../../scripts/EnsureWorkspace";

const root = join(import.meta.dir, "..", "..");
type RecordedDependencies = Record<string, Record<string, string>>;
type DependencyField = "dependencies" | "devDependencies" | "peerDependencies" | "optionalDependencies";
type Manifest = Partial<Record<DependencyField, Record<string, string>>> & { readonly name?: unknown };

const DEPENDENCY_FIELDS: readonly DependencyField[] = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
const recorded: RecordedDependencies = JSON.parse(readFileSync(join(import.meta.dir, "dependencies-recorded.json"), "utf8"));
const NEW_PACKAGES = ["packages/event-bus", "packages/notifications", "packages/webhooks", "packages/plugin-sdk", "packages/plugin-lint", "packages/project-git"];
const UNRECORDED_PACKAGES = ["packages/playwright-runner", "packages/script-runner"];
const known = new Set(Object.values(recorded).flatMap((deps) => Object.keys(deps)));

const PLUGIN_IDS = [
  "clock", "capability-sample",
  "tools", "script-tools", "code-graph", "code-review", "commands", "extractors", "issue-gate", "mcp", "skills",
  "providers", "models", "harnesses",
  "data", "notes-data", "storage", "auth", "secrets",
  "agent", "agents", "projects", "prompts", "seams", "trace",
  "browser-tools", "computer-tools", "computer-use-dictation", "dictation",
  "ui", "marketplace", "council", "task-board",
] as const;

type Relocation = { readonly identity: string; readonly originalKey: string; readonly destination: string };

const RELOCATIONS: readonly Relocation[] = [
  { identity: "@agent-harness/client-sdk", originalKey: `apps/${HARNESS_NAME}-client-sdk`, destination: `sdks/${HARNESS_NAME}-client-sdk` },
  { identity: "@agent-harness/plugin-sdk", originalKey: "packages/plugin-sdk", destination: `sdks/${HARNESS_NAME}-plugin-sdk` },
  { identity: "@agent-harness/ui-sdk", originalKey: "packages/ui-sdk", destination: `sdks/${HARNESS_NAME}-ui-sdk` },
  { identity: "@agent-harness/plugin-lint", originalKey: "packages/plugin-lint", destination: "tooling/plugin-lint" },
  ...PLUGIN_IDS.map((id): Relocation => ({
    identity: `@agent-harness/plugin-${id}`,
    originalKey: `packages/plugin-${id}`,
    destination: `plugins/${id}`,
  })),
];

type ResolvedWorkspace = { readonly key: string; readonly policyKey: string; readonly identity: string; readonly manifest: Manifest };

function relocationTable(moves: readonly Relocation[], recordedDeps: RecordedDependencies, newPackages: readonly string[]): { byDestination: Map<string, Relocation>; byOriginalKey: Map<string, Relocation> } {
  const byDestination = new Map<string, Relocation>();
  const byOriginalKey = new Map<string, Relocation>();
  const identities = new Set<string>();
  for (const move of moves) {
    if (move.destination === "" || move.originalKey === "" || move.destination === move.originalKey) {
      throw new Error(`NoNewDependency: relocation ${move.identity} has invalid paths`);
    }
    if (byDestination.has(move.destination)) throw new Error(`NoNewDependency: duplicate relocation destination ${move.destination}`);
    if (byOriginalKey.has(move.originalKey)) throw new Error(`NoNewDependency: duplicate relocation original key ${move.originalKey}`);
    if (identities.has(move.identity)) throw new Error(`NoNewDependency: duplicate relocation identity ${move.identity}`);
    if (Object.hasOwn(recordedDeps, move.destination)) throw new Error(`NoNewDependency: relocation destination ${move.destination} is a recorded key`);
    if (!Object.hasOwn(recordedDeps, move.originalKey) && !newPackages.includes(move.originalKey)) {
      throw new Error(`NoNewDependency: relocation ${move.destination} has unknown original key ${move.originalKey}`);
    }
    byDestination.set(move.destination, move);
    byOriginalKey.set(move.originalKey, move);
    identities.add(move.identity);
  }
  return { byDestination, byOriginalKey };
}

function readManifest(dir: string): Manifest {
  return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
}

const relativeDir = (project: string, dir: string): string => relative(project, dir).replaceAll("\\", "/") || ".";

export function resolveWorkspaces(rootPath: string, recordedDeps: RecordedDependencies = recorded, moves: readonly Relocation[] = RELOCATIONS, newPackages: readonly string[] = NEW_PACKAGES): { workspaces: ResolvedWorkspace[]; problems: string[] } {
  const project = resolve(rootPath);
  const table = relocationTable(moves, recordedDeps, newPackages);
  const scanned = [
    { key: ".", manifest: readManifest(project) },
    ...workspacePackages(project).map((one) => ({ key: relativeDir(project, one.dir), manifest: readManifest(one.dir) })),
  ];
  const problems: string[] = [];
  const identities = new Map<string, string[]>();
  for (const workspace of scanned) {
    const name = workspace.manifest.name;
    if (typeof name !== "string" || name.trim() === "") {
      problems.push(`${workspace.key}: manifest has no stable identity`);
      continue;
    }
    const owners = identities.get(name) ?? [];
    owners.push(workspace.key);
    identities.set(name, owners);
  }
  for (const [name, keys] of identities) {
    if (keys.length > 1) problems.push(`duplicate workspace identity ${name}: ${keys.join(", ")}`);
  }
  const workspaces: ResolvedWorkspace[] = [];
  const policyKeys = new Map<string, string>();
  for (const workspace of scanned) {
    const identity = typeof workspace.manifest.name === "string" ? workspace.manifest.name : "";
    if (identity === "") continue;
    const key = workspace.key;
    const destination = table.byDestination.get(key);
    const original = table.byOriginalKey.get(key);
    let policyKey = key;
    const expected = destination ?? original;
    if (expected !== undefined && identity !== expected.identity) {
      problems.push(`${key}: manifest identity ${identity} does not match ${expected.identity}`);
    } else if (destination !== undefined) {
      policyKey = destination.originalKey;
    } else if (original !== undefined || Object.hasOwn(recordedDeps, key) || key === "." || newPackages.includes(key) || UNRECORDED_PACKAGES.includes(key)) {
      policyKey = key;
    } else {
      problems.push(`unknown workspace ${key} (${identity}): not recorded and not a planned relocation`);
    }
    const owner = policyKeys.get(policyKey);
    if (owner !== undefined) problems.push(`duplicate dependency policy key ${policyKey}: ${owner}, ${key}`);
    else policyKeys.set(policyKey, key);
    workspaces.push({ key, policyKey, identity, manifest: workspace.manifest });
  }
  return { workspaces, problems };
}

const isThirdParty = (name: string, range: string): boolean => !name.startsWith("@agent-harness/") && !/^(workspace|file|link):/.test(range);

export function violations(rootPath: string, recordedDeps: RecordedDependencies = recorded, knownDeps: ReadonlySet<string> = known, moves: readonly Relocation[] = RELOCATIONS, newPackages: readonly string[] = NEW_PACKAGES): string[] {
  const resolved = resolveWorkspaces(rootPath, recordedDeps, moves, newPackages);
  const found = [...resolved.problems];
  for (const workspace of resolved.workspaces) {
    for (const field of DEPENDENCY_FIELDS) {
      for (const [name, range] of Object.entries(workspace.manifest[field] ?? {})) {
        if (!isThirdParty(name, range)) continue;
        const allowed = newPackages.includes(workspace.policyKey)
          ? field === "devDependencies" && knownDeps.has(name)
          : recordedDeps[workspace.policyKey]?.[name] !== undefined;
        if (!allowed) found.push(`${workspace.key}: ${name}@${range} (${field})`);
      }
    }
  }
  return found;
}

describe("no new dependency", () => {
  test("every third-party dependency of every package.json is in the list recorded before the event bus work", () => {
    expect(violations(root)).toEqual([]);
  });

  test.each(NEW_PACKAGES)("%s has no runtime dependency outside the workspace", (key) => {
    const workspace = resolveWorkspaces(root).workspaces.find((one) => one.policyKey === key);
    expect(workspace).toBeDefined();
    const runtime = Object.entries(workspace!.manifest.dependencies ?? {}).filter(([name, range]) => isThirdParty(name, range));
    expect(runtime.map(([name]) => `${workspace!.key}: ${name}`)).toEqual([]);
  });
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(manifests: readonly (readonly [dir: string, manifest: Record<string, unknown>])[], workspaces: readonly string[] = ["packages/*", "apps/*", "sdks/*", "plugins/*", "tooling/*"]): string {
  const project = mkdtempSync(join(tmpdir(), "no-new-dependency-"));
  dirs.push(project);
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: `${HARNESS_NAME}-fixture`, private: true, workspaces, dependencies: { zod: "^4.6.7" } }));
  for (const [dir, manifest] of manifests) {
    mkdirSync(join(project, dir), { recursive: true });
    writeFileSync(join(project, dir, "package.json"), JSON.stringify(manifest));
  }
  return project;
}

describe("workspace dependency policy across roots", () => {
  test("all 37 planned relocations resolve to their original recorded keys", () => {
    const destinations = fixture(RELOCATIONS.map((move) => [move.destination, { name: move.identity }] as const));
    const resolved = resolveWorkspaces(destinations);
    expect(resolved.problems).toEqual([]);
    const keys = new Map(resolved.workspaces.map((workspace) => [workspace.key, workspace.policyKey]));
    expect(keys.size).toBe(RELOCATIONS.length + 1);
    for (const move of RELOCATIONS) {
      expect(keys.get(move.destination)).toBe(move.originalKey);
    }
  });

  test("recorded dependencies of legacy and relocated workspaces are allowed in mixed roots", () => {
    const project = fixture([
      ["packages/core", { name: "@agent-harness/core", dependencies: { zod: "^4.6.7" }, devDependencies: { typescript: "^7.0.2" } }],
      [`apps/${HARNESS_NAME}-cli`, { name: "@agent-harness/cli", devDependencies: { typescript: "^7.0.2" } }],
      [`sdks/${HARNESS_NAME}-ui-sdk`, { name: "@agent-harness/ui-sdk", devDependencies: { react: "19.3.1", "@types/react": "19.3.3" } }],
      ["plugins/clock", { name: "@agent-harness/plugin-clock", devDependencies: { typescript: "^7.0.2" }, peerDependencies: { "@deepseek-ai/cordis": "^4.1.0" } }],
      ["tooling/plugin-lint", { name: "@agent-harness/plugin-lint", dependencies: { "@agent-harness/kernel": "workspace:*" }, devDependencies: { typescript: "^7.0.2", "typescript-ast": "npm:typescript@5.9.3" } }],
    ]);
    expect(violations(project)).toEqual([]);
  });

  test.each<[what: string, dir: string, manifest: Record<string, unknown>, violation: string]>([
    ["root", ".", { name: `${HARNESS_NAME}-fixture`, dependencies: { "left-pad": "1.0.0" } }, ".: left-pad@1.0.0 (dependencies)"],
    ["recorded package", "packages/core", { name: "@agent-harness/core", dependencies: { "left-pad": "1.0.0" } }, "packages/core: left-pad@1.0.0 (dependencies)"],
    ["relocated sdk", `sdks/${HARNESS_NAME}-ui-sdk`, { name: "@agent-harness/ui-sdk", dependencies: { "left-pad": "1.0.0" } }, `sdks/${HARNESS_NAME}-ui-sdk: left-pad@1.0.0 (dependencies)`],
    ["relocated plugin", "plugins/clock", { name: "@agent-harness/plugin-clock", dependencies: { "left-pad": "1.0.0" } }, "plugins/clock: left-pad@1.0.0 (dependencies)"],
    ["new package runtime dependency", "tooling/plugin-lint", { name: "@agent-harness/plugin-lint", dependencies: { typescript: "^7.0.2" } }, "tooling/plugin-lint: typescript@^7.0.2 (dependencies)"],
  ])("rejects an unauthorized dependency in %s", (_what, dir, manifest, violation) => {
    expect(violations(fixture([[dir, manifest]]))).toEqual([violation]);
  });

  test("fails closed on wrong identity, duplicate identity, and unknown workspaces", () => {
    const wrong = fixture([["plugins/clock", { name: "@agent-harness/impostor", dependencies: { zod: "^4.6.7" } }]]);
    expect(violations(wrong)).toContain("plugins/clock: manifest identity @agent-harness/impostor does not match @agent-harness/plugin-clock");
    const wrongOriginal = fixture([["packages/plugin-clock", { name: "@agent-harness/impostor" }]]);
    expect(violations(wrongOriginal)).toContain("packages/plugin-clock: manifest identity @agent-harness/impostor does not match @agent-harness/plugin-clock");
    const duplicate = fixture([
      ["packages/plugin-clock", { name: "@agent-harness/plugin-clock", devDependencies: { typescript: "^7.0.2" } }],
      ["plugins/clock", { name: "@agent-harness/plugin-clock", devDependencies: { typescript: "^7.0.2" } }],
    ]);
    expect(violations(duplicate)).toContain("duplicate workspace identity @agent-harness/plugin-clock: packages/plugin-clock, plugins/clock");
    const unknown = fixture([["tooling/unknown", { name: "@agent-harness/unknown" }]]);
    expect(violations(unknown)).toContain("unknown workspace tooling/unknown (@agent-harness/unknown): not recorded and not a planned relocation");
  });

  test("fails closed on malformed relocation maps", () => {
    const project = fixture([]);
    expect(() => resolveWorkspaces(project, recorded, [RELOCATIONS[0]!, RELOCATIONS[0]!])).toThrow("duplicate relocation destination");
    expect(() => resolveWorkspaces(project, recorded, [{ identity: "@agent-harness/unknown", originalKey: "packages/unknown", destination: "plugins/unknown" }])).toThrow("unknown original key");
  });
});
