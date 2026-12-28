/**
 * Architecture policy: every cross-package reference goes through a public
 * package entry.
 *
 * The policy is pure: it receives one resolved {@link ArchitectureEdge} and
 * returns `Diagnostic[]` without reading the checkout or mutating the edge.
 * Same-package local imports, external dependencies, builtins and type-only
 * imports of public entries are allowed. Private deep paths, repo-only export
 * wildcards, cross-workspace path/alias source imports, undeclared workspace
 * dependencies and imports of unowned repository files (such as `scripts/`)
 * are reported.
 */

import type { ArchitectureEdge, Diagnostic } from "./Architecture";
import { isDeclared } from "./Engine";

export const ARCHITECTURE_PUBLIC_ENTRY_RULE = "architecture-public-entry";

type Match = "match" | "blocked" | "none";

const toForward = (path: string): string => path.replaceAll("\\", "/").replace(/^\.\//, "");

function findingFile(edge: ArchitectureEdge): string {
  const rel = toForward(edge.finding.file);
  return `${toForward(edge.from.dir)}/${rel}`;
}

function diagnostic(edge: ArchitectureEdge, owner: string, fix: string): Diagnostic {
  return {
    rule: ARCHITECTURE_PUBLIC_ENTRY_RULE,
    file: findingFile(edge),
    line: edge.finding.line,
    specifier: edge.finding.specifier,
    owner,
    fix,
    form: edge.finding.form,
  };
}

/** The active public conditions for one finding; `repo` is deliberately absent. */
function publicConditions(edge: ArchitectureEdge): ReadonlySet<string> {
  const require = edge.finding.form === "require" || edge.finding.form === "import-equals";
  const runtime = require ? ["bun", "node", "require", "default"] : ["bun", "node", "import", "default"];
  return new Set(edge.finding.typeOnly ? ["types", ...runtime] : runtime);
}

/** Evaluate one `exports` target value under the active conditions, following key order. */
function evaluateConditions(value: unknown, active: ReadonlySet<string>): Match {
  if (typeof value === "string") {
    return "match";
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (evaluateConditions(item, active) === "match") {
        return "match";
      }
    }
    return "none";
  }
  if (value === null) {
    return "blocked";
  }
  if (typeof value === "object") {
    for (const [key, item] of Object.entries(value as Readonly<Record<string, unknown>>)) {
      if (!active.has(key)) {
        continue;
      }
      const result = evaluateConditions(item, active);
      if (result !== "none") {
        return result;
      }
    }
  }
  return "none";
}

/** The wildcard capture when `pattern` matches `key`, else null. */
function matchWildcard(pattern: string, key: string): string | null {
  const star = pattern.indexOf("*");
  if (star < 0) {
    return null;
  }
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  if (!key.startsWith(prefix) || !key.endsWith(suffix)) {
    return null;
  }
  return key.slice(prefix.length, key.length - suffix.length);
}

/** Node's pattern-key specificity: longer prefix first, then longer key. */
function comparePatterns(a: string, b: string): number {
  const prefixA = a.indexOf("*");
  const prefixB = b.indexOf("*");
  if (prefixA !== prefixB) {
    return prefixB - prefixA;
  }
  return b.length - a.length;
}

/** Whether a package `exports` value publicly exposes `subpath` under `active` conditions. */
function matchesExports(exportsValue: unknown, subpath: string, active: ReadonlySet<string>): boolean {
  if (exportsValue === undefined || exportsValue === null) {
    return false;
  }
  if (typeof exportsValue === "string" || Array.isArray(exportsValue)) {
    return subpath === "" && evaluateConditions(exportsValue, active) === "match";
  }
  if (typeof exportsValue !== "object") {
    return false;
  }
  const record = exportsValue as Readonly<Record<string, unknown>>;
  const keys = Object.keys(record);
  if (!keys.some((key) => key.startsWith("."))) {
    return subpath === "" && evaluateConditions(record, active) === "match";
  }
  const key = subpath === "" ? "." : `./${subpath.replace(/^\.\//, "")}`;
  if (Object.prototype.hasOwnProperty.call(record, key)) {
    return evaluateConditions(record[key], active) === "match";
  }
  const patterns = keys.filter((pattern) => pattern.includes("*")).sort(comparePatterns);
  for (const pattern of patterns) {
    if (matchWildcard(pattern, key) === null) {
      continue;
    }
    return evaluateConditions(record[pattern], active) === "match";
  }
  return false;
}

/** The subpath when `specifier` is the target package root or one of its subpaths, else null. */
function packageSubpath(targetName: string, specifier: string): string | null {
  if (specifier === targetName) {
    return "";
  }
  if (!specifier.startsWith(`${targetName}/`)) {
    return null;
  }
  const rest = specifier.slice(targetName.length + 1);
  if (rest === "" || rest.startsWith("/")) {
    return null;
  }
  return rest;
}

function pathKind(specifier: string): "relative" | "absolute" | null {
  if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..") {
    return "relative";
  }
  if (specifier.startsWith("/") || specifier.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(specifier)) {
    return "absolute";
  }
  return null;
}

function isInsidePackage(dir: string, file: string): boolean {
  const root = toForward(dir).replace(/\/+$/, "");
  return file === root || file.startsWith(`${root}/`);
}

function isInstalledDependency(file: string): boolean {
  return file.startsWith("node_modules/") || file.includes("/node_modules/");
}

function ownerOfRepoFile(file: string): string {
  const slash = file.indexOf("/");
  return slash > 0 ? file.slice(0, slash) : "repository";
}

function undeclaredFix(edge: ArchitectureEdge, target: NonNullable<ArchitectureEdge["target"]>): string {
  return `declare ${target.name} in ${toForward(edge.from.dir)}/package.json dependencies or peerDependencies`;
}

function privateEntryFix(target: NonNullable<ArchitectureEdge["target"]>): string {
  return `import ${target.name} through a public entry (its package root or a subpath declared in its package.json exports), not a private or wildcard-internal path`;
}

function repoOnlyFix(target: NonNullable<ArchitectureEdge["target"]>): string {
  return `import a public entry of ${target.name}; this subpath is reachable only through a repo-only export condition`;
}

function crossPathFix(kind: "relative" | "absolute", target: NonNullable<ArchitectureEdge["target"]>): string {
  return kind === "relative"
    ? `import ${target.name} through a public package entry instead of a relative source path into ${toForward(target.dir)}`
    : `replace the absolute source path with a public package entry of ${target.name}`;
}

function aliasFix(edge: ArchitectureEdge, target: NonNullable<ArchitectureEdge["target"]>): string {
  return `replace the source alias "${edge.finding.specifier}" with ${target.name} and import a public entry of ${target.name}`;
}

function escapeFix(repoTarget: string): string {
  return `do not import ${repoTarget} across the package boundary; move the shared code into a workspace package and import its public entry`;
}

/** The `architecture-public-entry` policy for one resolved module edge. */
export function architecturePublicEntry(edge: ArchitectureEdge): Diagnostic[] {
  if (edge.finding.specifier === "") {
    return [];
  }

  const { from, target } = edge;
  if (target !== null && (target.dir === from.dir || target.name === from.name)) {
    return [];
  }

  if (target === null) {
    const repoTarget = edge.repoTarget === undefined ? undefined : toForward(edge.repoTarget);
    if (repoTarget === undefined || isInsidePackage(from.dir, repoTarget) || isInstalledDependency(repoTarget)) {
      return [];
    }
    return [diagnostic(edge, ownerOfRepoFile(repoTarget), escapeFix(repoTarget))];
  }

  const specifier = edge.finding.specifier;
  const kind = pathKind(specifier);
  if (kind !== null) {
    return [diagnostic(edge, target.name, crossPathFix(kind, target))];
  }

  const subpath = packageSubpath(target.name, specifier);
  if (subpath === null) {
    return [diagnostic(edge, target.name, aliasFix(edge, target))];
  }

  const exportsValue: unknown = target.manifest.exports;
  const active = publicConditions(edge);
  const isPublic = exportsValue === undefined ? subpath === "" : matchesExports(exportsValue, subpath, active);
  const repoOnly = !isPublic && exportsValue !== undefined
    && matchesExports(exportsValue, subpath, new Set([...active, "repo"]));

  const diagnostics: Diagnostic[] = [];
  if (!isDeclared(from, target.name)) {
    diagnostics.push(diagnostic(edge, target.name, undeclaredFix(edge, target)));
  }
  if (!isPublic) {
    diagnostics.push(diagnostic(edge, target.name, repoOnly ? repoOnlyFix(target) : privateEntryFix(target)));
  }
  return diagnostics;
}
