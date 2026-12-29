/**
 * Shared contract and collector for the additive repository architecture lint.
 *
 * The collector scans every workspace package under all five workspace roots
 * (`apps/`, `packages/`, `sdks/`, `plugins/`, `tooling/`) once and turns the
 * scanner findings into `ArchitectureEdge`s. Policy modules in this directory
 * receive one edge or the complete edge list and return `Diagnostic[]`; they
 * import types only from this file and never rescan or mutate the checkout.
 */

import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

import { architectureDirection } from "./ArchitectureDirection";
import { architecturePublicEntry } from "./ArchitecturePublicEntry";
import { architectureRuntime } from "./ArchitectureRuntime";
import { architectureTranscriptSource } from "./ArchitectureTranscript";
import type ts from "typescript-ast";
import { discoverWorkspacePackages, type WorkspacePackage } from "./Engine";
import { ENGINE_SCOPE } from "./Names";
import { scan } from "./Scan";
import type { Diagnostic, Finding } from "./Types";

/** One resolved module reference between a source workspace package and its target. */
export type ArchitectureEdge = {
  /** The workspace package that holds the source file. */
  readonly from: WorkspacePackage;
  /** The workspace package that owns the target; null for external, builtin or unowned files. */
  readonly target: WorkspacePackage | null;
  /** The scanner finding, with a package-relative `file`. */
  readonly finding: Finding;
  /** The resolved target file relative to the repository root, when it resolves inside the repository. */
  readonly repoTarget?: string;
};

export type { Diagnostic, Finding, WorkspacePackage };

type PackageLookup = {
  readonly byName: ReadonlyMap<string, WorkspacePackage>;
  readonly byIdentity: ReadonlyMap<string, WorkspacePackage>;
  readonly longestDirFirst: readonly WorkspacePackage[];
};

function realRootOf(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    return resolve(root);
  }
}

function identityOf(name: string): string {
  return name.startsWith(ENGINE_SCOPE) ? name.slice(ENGINE_SCOPE.length) : name;
}

/** The repo-relative forward-slash path of an absolute path inside `root`, else undefined. */
function repoRelativeInside(root: string, absolute: string): string | undefined {
  const rel = relative(root, absolute).replaceAll("\\", "/");
  if (rel !== "" && rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel)) {
    return rel;
  }
  if (process.platform === "win32") {
    const rootForward = root.replaceAll("\\", "/").replace(/\/+$/, "");
    const absoluteForward = absolute.replaceAll("\\", "/");
    if (rootForward !== "" && absoluteForward.toLowerCase().startsWith(`${rootForward}/`.toLowerCase())) {
      return absoluteForward.slice(rootForward.length + 1);
    }
  }
  return undefined;
}

/** The bare package name of a specifier, or undefined for relative/absolute/builtin specifiers. */
function packageNameOfSpecifier(specifier: string): string | undefined {
  if (
    specifier === ""
    || specifier.startsWith(".")
    || specifier.startsWith("/")
    || specifier.startsWith("\\")
    || /^[A-Za-z]:[\\/]/.test(specifier)
    || specifier.startsWith("node:")
  ) {
    return undefined;
  }
  if (specifier.startsWith("@")) {
    const first = specifier.indexOf("/");
    if (first < 0) return specifier;
    const second = specifier.indexOf("/", first + 1);
    return second < 0 ? specifier : specifier.slice(0, second);
  }
  const slash = specifier.indexOf("/");
  return slash < 0 ? specifier : specifier.slice(0, slash);
}

function buildLookup(packages: readonly WorkspacePackage[]): PackageLookup {
  const byName = new Map<string, WorkspacePackage>();
  const byIdentity = new Map<string, WorkspacePackage>();
  for (const pkg of packages) {
    if (!byName.has(pkg.name)) byName.set(pkg.name, pkg);
    const identity = identityOf(pkg.name);
    if (!byIdentity.has(identity)) byIdentity.set(identity, pkg);
  }
  return {
    byName,
    byIdentity,
    longestDirFirst: [...packages].sort((a, b) => b.dir.length - a.dir.length || a.dir.localeCompare(b.dir)),
  };
}

function lookupName(lookup: PackageLookup, name: string | undefined): WorkspacePackage | undefined {
  if (name === undefined || name === "") return undefined;
  return lookup.byName.get(name) ?? lookup.byIdentity.get(identityOf(name));
}

function resolveByPath(lookup: PackageLookup, root: string, resolved: string): WorkspacePackage | undefined {
  const repoRel = repoRelativeInside(root, resolved);
  if (repoRel === undefined) return undefined;
  for (const pkg of lookup.longestDirFirst) {
    if (repoRel === pkg.dir) return pkg;
    if (!repoRel.startsWith(`${pkg.dir}/`)) continue;
    const inside = repoRel.slice(pkg.dir.length + 1);
    // A package-local node_modules install is an external copy, not the package's source.
    if (inside === "node_modules" || inside.startsWith("node_modules/") || inside.includes("/node_modules/")) {
      return undefined;
    }
    return pkg;
  }
  return undefined;
}

/**
 * Resolve the target workspace package of one finding by actual owner, then by
 * the resolved file path (aliases and relative paths), then by an unresolved
 * workspace package specifier. Returns null for external packages, builtins and
 * unowned repository files such as scripts outside the workspace roots.
 */
function resolveTarget(lookup: PackageLookup, root: string, finding: Finding): WorkspacePackage | null {
  if (finding.resolved !== undefined) {
    const fromPath = resolveByPath(lookup, root, finding.resolved);
    if (fromPath !== undefined) return fromPath;
    // A resolved file outside every workspace package is external or unowned.
    return null;
  }
  const fromOwner = lookupName(lookup, finding.owner);
  if (fromOwner !== undefined) return fromOwner;
  const fromSpecifier = lookupName(lookup, packageNameOfSpecifier(finding.specifier));
  return fromSpecifier ?? null;
}

function repoRelativeResolved(root: string, finding: Finding): string | undefined {
  return finding.resolved === undefined ? undefined : repoRelativeInside(root, finding.resolved);
}

/** Collect every architecture edge of a checkout once, in deterministic package/file/line order. */
export function collectArchitectureEdges(root: string, onSource?: (pkg: WorkspacePackage, source: ts.SourceFile) => void): ArchitectureEdge[] {
  const absRoot = resolve(root);
  const realRoot = realRootOf(absRoot);
  const packages = discoverWorkspacePackages(absRoot);
  const lookup = buildLookup(packages);
  const edges: ArchitectureEdge[] = [];
  for (const pkg of packages) {
    if (process.env.LINT_PROGRESS) console.error(Math.round(process.uptime()), pkg.dir);
    for (const finding of scan(join(absRoot, pkg.dir), onSource === undefined ? undefined : (source) => onSource(pkg, source))) {
      const target = resolveTarget(lookup, realRoot, finding);
      const repoTarget = repoRelativeResolved(realRoot, finding);
      edges.push({
        from: pkg,
        target,
        finding,
        ...(repoTarget === undefined ? {} : { repoTarget }),
      });
    }
  }
  return edges;
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Deterministic diagnostic order shared by the library call and the CLI report. */
export function compareArchitectureDiagnostics(a: Diagnostic, b: Diagnostic): number {
  return compareText(a.file, b.file)
    || a.line - b.line
    || compareText(a.rule, b.rule)
    || compareText(a.specifier, b.specifier)
    || compareText(a.form ?? "", b.form ?? "")
    || compareText(a.owner, b.owner)
    || compareText(a.fix, b.fix);
}

/**
 * Run the repository architecture lint over a full checkout and return every
 * diagnostic from the three policy modules. Report-only: no baseline and no
 * exemptions are applied here.
 */
export function lintArchitecture(root: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const edges = collectArchitectureEdges(root, (pkg, source) => diagnostics.push(...architectureTranscriptSource(pkg, source)));
  for (const edge of edges) {
    diagnostics.push(...architectureDirection(edge));
    diagnostics.push(...architecturePublicEntry(edge));
  }
  diagnostics.push(...architectureRuntime(edges));
  return diagnostics.sort(compareArchitectureDiagnostics);
}
