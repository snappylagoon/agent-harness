import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

import { ENGINE_SCOPE } from "./Names";
import { lintManifest } from "./Manifest";
import { lintPlugin } from "./Plugin";
import { scan } from "./Scan";
import type { Diagnostic, Finding } from "./Types";

/**
 * The engine half of the plugin-boundary checker.
 *
 * `lintEngine` scans every workspace package and app, rejects plugin imports
 * from engine libraries (including the SDK), and, for the four approved
 * composition roots (host, app, cli, api), requires each plugin import to be a
 * declared dependency reached through a public entry. Legacy internal plugins
 * are then checked with `lintPlugin` and their diagnostics merged repo-relative.
 *
 * It returns raw violations: the coordinator owns the ratchet/baseline.
 */

const HARNESS_SCOPE = ENGINE_SCOPE.slice(0, -1);

/** `plugin-` folders that are engine libraries, not plugins: a plugin imports them, never the reverse. */
const SDK_FOLDERS: ReadonlySet<string> = new Set(["plugin-sdk", "plugin-lint"]);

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
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly exports?: Readonly<Record<string, unknown>>;
}

export interface WorkspacePackage {
  /** Repo-relative directory with forward slashes: `packages/core` or `apps/agent-harness-app`. */
  readonly dir: string;
  readonly folder: string;
  readonly name: string;
  readonly role: Role;
  readonly manifest: PackageManifest;
}

export function roleOf(dir: string, folder: string): Role {
  if (COMPOSITION_DIRS.has(dir)) return "composition";
  if (folder.startsWith("plugin-") && !SDK_FOLDERS.has(folder)) return "plugin";
  return "library";
}

function discover(root: string): WorkspacePackage[] {
  const packages: WorkspacePackage[] = [];
  for (const kind of ["packages", "apps"] as const) {
    const base = join(root, kind);
    if (!existsSync(base)) continue;
    for (const folder of readdirSync(base)) {
      const manifestPath = join(base, folder, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as PackageManifest;
      const dir = `${kind}/${folder}`;
      packages.push({ dir, folder, name: manifest.name ?? folder, role: roleOf(dir, folder), manifest });
    }
  }
  return packages.sort((a, b) => a.dir.localeCompare(b.dir));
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
  const name = `${HARNESS_SCOPE}/${owner}`;
  return name in (from.manifest.dependencies ?? {})
    || name in (from.manifest.peerDependencies ?? {})
    || name in (from.manifest.optionalDependencies ?? {});
}

function unscope(name: string): string {
  return name.startsWith(`${HARNESS_SCOPE}/`) ? name.slice(HARNESS_SCOPE.length + 1) : name;
}

function repoRelative(root: string, absolute: string): string {
  return relative(root, absolute).replaceAll("\\", "/");
}

function packageFolderOf(repoRelativePath: string): string | null {
  const match = /^(packages|apps)\/([^/]+)\//.exec(repoRelativePath);
  return match?.[2] ?? null;
}

/** Resolves a finding to the folder of the workspace package it targets (via scan's owner or resolved real path). */
function resolveOwner(root: string, finding: Finding, byFolder: ReadonlyMap<string, WorkspacePackage>): string | null {
  if (finding.owner !== undefined) {
    const owner = unscope(finding.owner);
    if (byFolder.has(owner)) return owner;
  }
  if (finding.resolved !== undefined) {
    const folder = packageFolderOf(repoRelative(root, finding.resolved));
    if (folder !== null && byFolder.has(folder)) return folder;
  }
  for (const name of [finding.owner, finding.specifier]) {
    const folder = name?.startsWith(ENGINE_SCOPE + "plugin-") ? name.split("/")[1] : undefined;
    if (folder && !SDK_FOLDERS.has(folder)) return folder;
  }
  return null;
}

function isPublicImport(target: WorkspacePackage, finding: Finding): boolean {
  const prefix = `${HARNESS_SCOPE}/${target.folder}`;
  if (!finding.specifier.startsWith(prefix)) return false;
  const rest = finding.specifier.slice(prefix.length);
  const subpath = rest.startsWith("/") ? rest.slice(1) : rest;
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
  const owner = resolveOwner(root, finding, byFolder);
  if (owner === null || owner === from.folder) return [];

  let target = byFolder.get(owner);
  if (!target && roleOf("", owner) === "plugin") {
    const name = HARNESS_SCOPE + "/" + owner;
    const path = join(root, "node_modules", name, "package.json");
    const manifest = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
    target = { dir: "node_modules/" + name, folder: owner, name, role: "plugin", manifest };
  }
  if (target === undefined || target.role !== "plugin") return [];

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

/** Runs the engine boundary lint over a full checkout and returns the raw violations with repo-relative files. */
export function lintEngine(root: string): Diagnostic[] {
  const packages = discover(root);
  const version = (file: string): string => JSON.parse(readFileSync(join(root, file, "package.json"), "utf8")).version;
  const host = version(".");
  const sdk = existsSync(join(root, "packages/plugin-sdk/package.json")) ? version("packages/plugin-sdk") : undefined;
  const byFolder = new Map<string, WorkspacePackage>();
  for (const pkg of packages) {
    byFolder.set(pkg.folder, pkg);
  }

  const diagnostics: Diagnostic[] = [];
  for (const pkg of packages) {
    if (pkg.role === "plugin") continue;
    if (process.env.LINT_PROGRESS) console.error(Math.round(process.uptime()), pkg.dir);
    for (const finding of scan(join(root, pkg.dir))) {
      diagnostics.push(...classifyFinding(root, pkg, finding, byFolder));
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
