import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { ENGINE_SCOPE, SDK_PACKAGE } from "./Names";
import { lintManifest } from "./Manifest";
import { lintPlugin } from "./Plugin";
import { scan } from "./Scan";
import type { Diagnostic, Finding } from "./Types";
import { workspaceFolders } from "./Workspace";

/**
 * The engine half of the plugin-boundary checker.
 *
 * `lintEngine` scans every workspace package and app, rejects plugin imports
 * from engine libraries (including the SDK), and, for the four approved
 * composition roots (host, app, cli, api), requires each plugin import to be a
 * declared dependency reached through a public entry. Plugins are then checked
 * with `lintPlugin` and `lintManifest` and their diagnostics merged repo-relative.
 *
 * Discovery covers both layouts: legacy `packages/*` and `apps/*`, and the
 * consolidated `sdks/*`, `plugins/*` and `tooling/*`. Roles and imports follow
 * package identity, not folder spelling, so a package keeps its role wherever
 * it lives.
 *
 * It returns raw violations: the coordinator owns the ratchet/baseline.
 */

const HARNESS_SCOPE = ENGINE_SCOPE.slice(0, -1);

/** Folders that are engine libraries or tooling, not plugins, in either layout. */
const LIBRARY_FOLDERS: ReadonlySet<string> = new Set([
  "plugin-sdk",
  "plugin-lint",
  "ui-sdk",
  "client-sdk",
  "agent-harness-plugin-sdk",
  "agent-harness-ui-sdk",
  "agent-harness-client-sdk",
]);

/** The approved composition roots: the only engine places allowed to import plugins. */
const COMPOSITION_DIRS: ReadonlySet<string> = new Set([
  "packages/host",
  "apps/agent-harness-app",
  "apps/agent-harness-cli",
  "apps/agent-harness-api",
]);

export type Role = "library" | "plugin" | "composition";

export interface PackageManifest {
  readonly name?: string;
  readonly version?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly exports?: Readonly<Record<string, unknown>>;
}

export interface WorkspacePackage {
  /** Repo-relative directory with forward slashes: `packages/core`, `plugins/clock`. */
  readonly dir: string;
  readonly folder: string;
  readonly name: string;
  readonly role: Role;
  readonly manifest: PackageManifest;
}

/**
 * The role of a workspace directory. Composition roots are explicit paths;
 * `plugins/*` holds plugins, `sdks/*` and `tooling/*` hold libraries, and a
 * legacy `packages/plugin-*` folder is a plugin unless its identity is one of
 * the engine libraries (`plugin-sdk`, `plugin-lint`). An explicit package name
 * keeps a plugin classified by identity when its folder does not carry the
 * `plugin-` prefix.
 */
export function roleOf(dir: string, folder: string, name?: string): Role {
  if (COMPOSITION_DIRS.has(dir)) return "composition";
  if (dir.startsWith("plugins/")) return LIBRARY_FOLDERS.has(folder) ? "library" : "plugin";
  if (dir.startsWith("sdks/") || dir.startsWith("tooling/")) return "library";
  if (folder.startsWith("plugin-") && !LIBRARY_FOLDERS.has(folder)) return "plugin";
  if (name !== undefined) {
    const identity = unscope(name);
    if (identity.startsWith("plugin-") && !LIBRARY_FOLDERS.has(identity)) return "plugin";
  }
  return "library";
}

function discover(root: string): WorkspacePackage[] {
  const packages: WorkspacePackage[] = [];
  for (const { dir, folder, path } of workspaceFolders(root)) {
    const manifest = JSON.parse(readFileSync(join(path, "package.json"), "utf8")) as PackageManifest;
    const name = manifest.name ?? folder;
    packages.push({ dir, folder, name, role: roleOf(dir, folder, name), manifest });
  }
  return packages;
}

/** The public entries (`.` and every explicit, non-wildcard subpath) a package exposes. */
export function publicEntries(manifest: PackageManifest): ReadonlySet<string> {
  const entries = new Set<string>();
  for (const [key, value] of Object.entries(manifest.exports ?? {})) {
    const runtime = typeof value === "object" && value !== null && "default" in value
      ? (value as { readonly default?: unknown }).default
      : value;
    if (typeof runtime === "string" && !key.includes("*")) {
      entries.add(key === "." ? "" : key.replace(/^\.\//, ""));
    }
  }
  return entries;
}

/** Whether a composition package declares `@agent-harness/<owner>` as a dependency, peer or optional peer. */
export function isDeclared(from: WorkspacePackage, owner: string): boolean {
  const name = owner.startsWith(`${HARNESS_SCOPE}/`) ? owner : `${HARNESS_SCOPE}/${owner}`;
  return name in (from.manifest.dependencies ?? {})
    || name in (from.manifest.peerDependencies ?? {})
    || name in (from.manifest.optionalDependencies ?? {});
}

function unscope(name: string): string {
  return name.startsWith(`${HARNESS_SCOPE}/`) ? name.slice(HARNESS_SCOPE.length + 1) : name;
}

function packageIdentity(pkg: WorkspacePackage): string {
  return unscope(pkg.name);
}

function repoRelative(root: string, absolute: string): string {
  return relative(root, absolute).replaceAll("\\", "/");
}

function packageFolderOf(repoRelativePath: string): string | null {
  const match = /^(apps|packages|sdks|plugins|tooling)\/([^/]+)\//.exec(repoRelativePath);
  return match?.[2] ?? null;
}

function packageDirOf(repoRelativePath: string): string | null {
  const match = /^((?:apps|packages|sdks|plugins|tooling)\/[^/]+)\//.exec(repoRelativePath);
  return match?.[1] ?? null;
}

function lookupPackage(byKey: ReadonlyMap<string, WorkspacePackage>, key: string): WorkspacePackage | undefined {
  const direct = byKey.get(key);
  if (direct !== undefined) return direct;
  for (const pkg of byKey.values()) {
    if (packageIdentity(pkg) === key || pkg.folder === key) return pkg;
  }
  return undefined;
}

function lookupPackageByDir(byKey: ReadonlyMap<string, WorkspacePackage>, dir: string): WorkspacePackage | undefined {
  for (const pkg of byKey.values()) {
    if (pkg.dir === dir) return pkg;
  }
  return undefined;
}

function syntheticPlugin(root: string, identity: string): WorkspacePackage {
  const name = `${HARNESS_SCOPE}/${identity}`;
  const path = join(root, "node_modules", name, "package.json");
  const manifest = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as PackageManifest : {};
  return { dir: `node_modules/${name}`, folder: identity, name, role: "plugin", manifest };
}

/** Resolves a finding to the workspace package it targets (via scan's owner, resolved path, or plugin identity). */
function resolveTarget(root: string, finding: Finding, byKey: ReadonlyMap<string, WorkspacePackage>): WorkspacePackage | null {
  if (finding.owner !== undefined) {
    const identity = unscope(finding.owner);
    const known = lookupPackage(byKey, identity);
    if (known !== undefined) return known;
    if (roleOf("", identity) === "plugin") return syntheticPlugin(root, identity);
  }
  if (finding.resolved !== undefined) {
    const rel = repoRelative(root, finding.resolved);
    const dir = packageDirOf(rel);
    if (dir !== null) {
      const known = lookupPackageByDir(byKey, dir);
      if (known !== undefined) return known;
    }
    const folder = packageFolderOf(rel);
    if (folder !== null) {
      const known = lookupPackage(byKey, folder);
      if (known !== undefined) return known;
    }
  }
  for (const name of [finding.owner, finding.specifier]) {
    if (name?.startsWith(`${ENGINE_SCOPE}plugin-`)) {
      const identity = name.slice(ENGINE_SCOPE.length).split("/")[0]!;
      if (roleOf("", identity) === "plugin") return syntheticPlugin(root, identity);
    }
  }
  return null;
}

function isPublicImport(target: WorkspacePackage, finding: Finding): boolean {
  if (finding.specifier !== target.name && !finding.specifier.startsWith(`${target.name}/`)) return false;
  const subpath = finding.specifier === target.name ? "" : finding.specifier.slice(target.name.length + 1);
  return publicEntries(target.manifest).has(subpath);
}

const FIX_LIBRARY = "an engine library or the SDK must not import a plugin implementation; move the dependency behind an engine contract or an approved composition root";
const FIX_UNDECLARED = "declare the plugin in this package's dependencies or peerDependencies before importing it";
const FIX_PRIVATE = "import the plugin through a public entry (its package root or a declared subpath), not a deep or repo-only path";

function makeDiagnostic(rule: string, from: WorkspacePackage, finding: Finding, owner: string, fix: string): Diagnostic {
  return {
    rule,
    file: `${from.dir}/${finding.file}`,
    line: finding.line,
    specifier: finding.specifier,
    owner,
    fix,
    form: finding.form,
  };
}

/** The engine policy for one finding of one package/app. Pure, so the guard tests can drive it with a table. */
export function classifyFinding(
  root: string,
  from: WorkspacePackage,
  finding: Finding,
  byFolder: ReadonlyMap<string, WorkspacePackage>,
): Diagnostic[] {
  const target = resolveTarget(root, finding, byFolder);
  if (target === null || target.dir === from.dir || target.name === from.name) return [];
  if (target.role !== "plugin") return [];

  const owner = packageIdentity(target);

  if (from.role === "library") {
    return [makeDiagnostic("engine-library-imports-plugin", from, finding, owner, FIX_LIBRARY)];
  }

  if (from.role === "composition") {
    const diagnostics: Diagnostic[] = [];
    if (!isDeclared(from, owner)) {
      diagnostics.push(makeDiagnostic("engine-composition-undeclared-plugin", from, finding, owner, FIX_UNDECLARED));
    }
    if (!isPublicImport(target, finding)) {
      diagnostics.push(makeDiagnostic("engine-composition-private-plugin", from, finding, owner, FIX_PRIVATE));
    }
    return diagnostics;
  }

  return [];
}

function manifestVersion(root: string, dir: string): string | undefined {
  const path = join(root, dir, "package.json");
  if (!existsSync(path)) return undefined;
  const manifest = JSON.parse(readFileSync(path, "utf8")) as PackageManifest;
  return typeof manifest.version === "string" ? manifest.version : undefined;
}

/** The plugin SDK version from the consolidated `sdks/*` path, legacy `packages/*` path, or its package identity. */
function sdkVersion(root: string, packages: readonly WorkspacePackage[]): string | undefined {
  const direct = manifestVersion(root, "sdks/agent-harness-plugin-sdk")
    ?? manifestVersion(root, "packages/plugin-sdk");
  if (direct !== undefined) return direct;
  for (const pkg of packages) {
    if (pkg.name === SDK_PACKAGE) return pkg.manifest.version ?? manifestVersion(root, pkg.dir);
  }
  return undefined;
}

/** Runs the engine boundary lint over a full checkout and returns the raw violations with repo-relative files. */
export function lintEngine(root: string): Diagnostic[] {
  const packages = discover(root);
  const host = manifestVersion(root, ".");
  if (host === undefined) {
    throw new Error(`plugin-lint: ${root}/package.json has no version`);
  }
  const sdk = sdkVersion(root, packages);
  const byKey = new Map<string, WorkspacePackage>();
  for (const pkg of packages) {
    byKey.set(pkg.folder, pkg);
    byKey.set(packageIdentity(pkg), pkg);
  }

  const diagnostics: Diagnostic[] = [];
  for (const pkg of packages) {
    if (pkg.role === "plugin") continue;
    if (process.env.LINT_PROGRESS) console.error(Math.round(process.uptime()), pkg.dir);
    for (const finding of scan(join(root, pkg.dir))) {
      diagnostics.push(...classifyFinding(root, pkg, finding, byKey));
    }
  }

  for (const pkg of packages) {
    if (pkg.role !== "plugin") continue;
    if (process.env.LINT_PROGRESS) console.error(Math.round(process.uptime()), pkg.dir);
    const dir = join(root, pkg.dir);
    for (const diagnostic of [...lintPlugin(dir), ...lintManifest(dir, host, sdk)]) {
      diagnostics.push({ ...diagnostic, owner: diagnostic.owner || pkg.name, file: `${pkg.dir}/${diagnostic.file}` });
    }
  }

  return diagnostics;
}
