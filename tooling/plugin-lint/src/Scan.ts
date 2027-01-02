/**
 * The shared AST scanner of the plugin separation lint checker.
 *
 * `scan(root)` reads every source file of the package at `root` (including
 * untracked files, excluding generated output and installed dependencies) and
 * returns one {@link Finding} per module reference, in file then source order.
 *
 * The scanner is policy-free: it reports the whole reference graph together
 * with the resolution it can establish, and the role-specific linters classify
 * it. Resolution failures are not swallowed — a reference whose target does
 * not exist is still reported (without `resolved`/`owner`), while a genuinely
 * broken target (a malformed package manifest, a bad realpath) throws.
 *
 * Resolution order for a bare specifier follows the consumer: tsconfig `paths`
 * aliases first (they mirror the repo `./*` export condition), then the
 * `node_modules` chain, then the workspace mapping over `apps/*`, `packages/*`,
 * `sdks/*`, `plugins/*` and `tooling/*`, so the scanner works both with and
 * without an installed tree and across mixed legacy/consolidated layouts.
 */

import { lstatSync, readdirSync, readFileSync, realpathSync, statSync, type Dirent } from "node:fs";
import { dirname, extname, join, relative, resolve, basename } from "node:path";
import ts from "typescript-ast";

import type { Finding, ResolutionOrigin } from "./Types";
import { GROUP_FOLDERS, WORKSPACE_ROOTS, workspaceFolders } from "./Workspace";
import { matchWildcard } from "./Wildcard";

/** Source extensions the scanner reads; `.d.ts`, `.d.mts` and `.d.cts` end in one of these. */
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"]);

/** Installed dependencies and generated output are never scanned. */
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  "lib-cov",
  ".git",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  ".cache",
  ".parcel-cache",
  ".svelte-kit",
]);

const FILE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs", ".d.ts", ".json"] as const;
const INDEX_FILES = ["index.ts", "index.tsx", "index.js", "index.jsx", "index.mts", "index.cts", "index.mjs", "index.cjs", "index.d.ts"] as const;

/** Conditions Bun enables for an ESM import; the object key order of `exports` decides among active conditions. */
const RUNTIME_EXPORT_CONDITIONS: ReadonlySet<string> = new Set(["bun", "node", "import", "default"]);
/** Conditions a type-only import may use in addition to the runtime conditions. */
const TYPE_EXPORT_CONDITIONS: ReadonlySet<string> = new Set(["types", "bun", "node", "import", "default"]);

type PackageManifest = {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly main?: unknown;
  readonly types?: unknown;
  readonly exports?: unknown;
  readonly workspaces?: unknown;
};

type PathMapping = { readonly pattern: string; readonly targets: readonly string[] };

type ResolutionContext = {
  readonly workspaceRoot: string | null;
  readonly workspaceByName: ReadonlyMap<string, string>;
  readonly pathMappings: readonly PathMapping[];
  readonly baseDir: string;
};

type Resolution = { readonly resolved?: string; readonly owner?: string; readonly origin?: ResolutionOrigin };

type RawFinding = Finding & { readonly pos: number };

const toForward = (path: string): string => path.replaceAll("\\", "/");

function isFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// File discovery
// ---------------------------------------------------------------------------

/**
 * Generated Tauri build output can contain bundled JavaScript under the app
 * package. Skip only those exact generated directories so a source folder that
 * happens to be named `target` or `resources` is still scanned.
 */
function isGeneratedOutput(root: string, dir: string, name: string): boolean {
  const path = toForward(relative(root, join(dir, name)));
  return path === "src-tauri/target" || path === "src-tauri/resources";
}

function collectSourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    const entries: Dirent[] = readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isDirectory() && (entry.name.startsWith(".") || SKIPPED_DIRECTORIES.has(entry.name) || isGeneratedOutput(root, dir, entry.name) || (dir === join(root, "vendor") && ["plugin-sdk", "plugin-lint"].includes(entry.name)))) {
        continue;
      }
      // A package inside a group folder is scanned as itself, not as part of the group package.
      if (entry.isDirectory() && dir === root && GROUP_FOLDERS.has(basename(root)) && basename(dirname(root)) === "packages" && isFile(join(dir, entry.name, "package.json"))) {
        continue;
      }
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        // A symlink to a file is scanned through its target (realpath exposes
        // the actual location); a symlink to a directory is not followed.
        if (isFile(abs) && SOURCE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
          out.push(abs);
        }
      }
    }
  };
  walk(root);
  return out;
}

// ---------------------------------------------------------------------------
// AST extraction
// ---------------------------------------------------------------------------

function scriptKindFor(file: string): ts.ScriptKind {
  const lower = file.toLowerCase();
  if (lower.endsWith(".tsx")) {
    return ts.ScriptKind.TSX;
  }
  if (lower.endsWith(".jsx")) {
    return ts.ScriptKind.JSX;
  }
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function moduleSpecifierOf(argument: ts.Expression | undefined): { readonly specifier: string; readonly computed: boolean } {
  if (argument !== undefined && ts.isStringLiteralLike(argument)) {
    return { specifier: argument.text, computed: false };
  }
  return { specifier: "", computed: true };
}

export function moduleReferences(text: string): Finding[] {
  return collectFindings("output.js", ts.createSourceFile("output.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
}

function collectFindings(file: string, source: ts.SourceFile): RawFinding[] {
  const out: RawFinding[] = [];
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

  const push = (
    node: ts.Node,
    specNode: ts.Node | undefined,
    specifier: string,
    form: string,
    typeOnly: boolean,
    computed: boolean,
  ): void => {
    out.push({ file, line: lineOf(specNode ?? node), specifier, form, typeOnly, computed, pos: (specNode ?? node).getStart(source) });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const { specifier, computed } = moduleSpecifierOf(node.moduleSpecifier);
      if (clause === undefined) {
        push(node, node.moduleSpecifier, specifier, "side-effect", false, computed);
      } else {
        push(node, node.moduleSpecifier, specifier, "import", clause.isTypeOnly, computed);
      }
    } else if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier !== undefined) {
        const { specifier, computed } = moduleSpecifierOf(node.moduleSpecifier);
        push(node, node.moduleSpecifier, specifier, "export", node.isTypeOnly, computed);
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      const reference = node.moduleReference;
      if (ts.isExternalModuleReference(reference) && ts.isStringLiteralLike(reference.expression)) {
        push(node, reference.expression, reference.expression.text, "import-equals", node.isTypeOnly, false);
      }
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const { specifier, computed } = moduleSpecifierOf(node.arguments[0]);
        push(node, node.arguments[0], specifier, "dynamic", false, computed);
      } else if (ts.isIdentifier(node.expression) && node.expression.text === "require" && node.arguments.length >= 1) {
        const { specifier, computed } = moduleSpecifierOf(node.arguments[0]);
        push(node, node.arguments[0], specifier, "require", false, computed);
      }
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      if (ts.isLiteralTypeNode(argument) && ts.isStringLiteralLike(argument.literal)) {
        push(node, argument, argument.literal.text, "import-type", true, false);
      } else {
        push(node, argument, "", "import-type", true, true);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

// ---------------------------------------------------------------------------
// File resolution helpers
// ---------------------------------------------------------------------------

/** Resolve an extensionless or directory path to an existing file, or null. */
function resolveFile(abs: string): string | null {
  if (isFile(abs)) {
    return abs;
  }
  for (const extension of FILE_EXTENSIONS) {
    if (isFile(abs + extension)) {
      return abs + extension;
    }
  }
  for (const index of INDEX_FILES) {
    const candidate = join(abs, index);
    if (isFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** The nearest package `name` that owns a file, walking ancestor package.json files. */
function ownerOfFile(file: string): string | undefined {
  let dir = dirname(file);
  for (;;) {
    const manifest = join(dir, "package.json");
    if (isFile(manifest)) {
      const parsed = JSON.parse(readFileSync(manifest, "utf8")) as PackageManifest;
      if (typeof parsed.name === "string" && parsed.name.length > 0) {
        return parsed.name;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}

/** The real path of an existing file, or undefined when there is none. */
function realOf(file: string | null): string | undefined {
  return file === null ? undefined : realpathSync(file);
}

// ---------------------------------------------------------------------------
// Package resolution
// ---------------------------------------------------------------------------

/** Split a bare specifier into the package name and the trailing subpath. */
function splitPackageSpecifier(specifier: string): { readonly name: string; readonly subpath: string } {
  if (specifier.startsWith("@")) {
    const first = specifier.indexOf("/");
    if (first < 0) {
      return { name: specifier, subpath: "" };
    }
    const second = specifier.indexOf("/", first + 1);
    if (second < 0) {
      return { name: specifier, subpath: "" };
    }
    return { name: specifier.slice(0, second), subpath: specifier.slice(second + 1) };
  }
  const first = specifier.indexOf("/");
  if (first < 0) {
    return { name: specifier, subpath: "" };
  }
  return { name: specifier.slice(0, first), subpath: specifier.slice(first + 1) };
}

/** Walk the `node_modules` chain upward from `fromDir` for a package directory. */
function findPackageDir(name: string, fromDir: string): string | null {
  let dir = resolve(fromDir);
  for (;;) {
    const candidate = join(dir, "node_modules", ...name.split("/"));
    if (isDirectory(candidate)) {
      return realpathSync(candidate);
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

/** The string target of an `exports` value, following Bun's active conditions in package key order. */
function conditionTarget(value: unknown, typeOnly: boolean): string | null {
  const active = typeOnly ? TYPE_EXPORT_CONDITIONS : RUNTIME_EXPORT_CONDITIONS;
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const target = conditionTarget(item, typeOnly);
      if (target !== null) {
        return target;
      }
    }
    return null;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Readonly<Record<string, unknown>>)) {
      if (!active.has(key)) {
        continue;
      }
      const target = conditionTarget(item, typeOnly);
      if (target !== null) {
        return target;
      }
      if (item === null) {
        return null;
      }
    }
  }
  return null;
}

/** Resolve a subpath to a target string via the package `exports` map, else null. */
function resolveExports(exports: unknown, subpath: string, typeOnly = false): string | null {
  if (typeof exports === "string") {
    return subpath === "" ? exports : null;
  }
  if (exports === null || exports === undefined) {
    return null;
  }
  if (Array.isArray(exports)) {
    for (const item of exports) {
      const target = resolveExports(item, subpath, typeOnly);
      if (target !== null) {
        return target;
      }
    }
    return null;
  }
  if (typeof exports !== "object") {
    return null;
  }
  const record = exports as Readonly<Record<string, unknown>>;
  const key = subpath === "" ? "." : `./${subpath.replace(/^\.\//, "")}`;
  if (key in record) {
    const target = conditionTarget(record[key], typeOnly);
    if (typeof target === "string") {
      return target;
    }
  }
  for (const [pattern, value] of Object.entries(record)) {
    if (!pattern.includes("*")) {
      continue;
    }
    const captured = matchWildcard(pattern, key);
    if (captured === null) {
      continue;
    }
    const target = conditionTarget(value, typeOnly);
    if (typeof target === "string") {
      return target.replace("*", captured);
    }
  }
  return null;
}

/** The real path of a package's public root entry (`exports["."]` or the `main`/`types` fallback), else undefined. */
export function publicPackageEntry(packageRoot: string, typeOnly = false): string | undefined {
  const real = realpathSync(packageRoot);
  const manifest = JSON.parse(readFileSync(join(real, "package.json"), "utf8")) as PackageManifest;
  const target = resolveExports(manifest.exports, "", typeOnly);
  if (manifest.exports !== undefined && manifest.exports !== null) {
    // An exports map is authoritative: a missing "." denies the package root.
    const exported = target === null ? undefined : realOf(resolveFile(join(real, target)));
    return exported === undefined ? undefined : toForward(exported);
  }
  let resolved = realOf(resolveFile(join(real, "")));
  if (resolved === undefined) {
    const entry = typeof manifest.main === "string" ? manifest.main : typeof manifest.types === "string" ? manifest.types : null;
    resolved = entry === null ? undefined : realOf(resolveFile(join(real, entry)));
  }
  return resolved === undefined ? undefined : toForward(resolved);
}

/** The real package root found from `fromDir` through the node_modules chain or the workspace map, ignoring tsconfig aliases. */
export function resolvePackageRootFrom(fromDir: string, name: string): string | undefined {
  const installed = findPackageDir(name, fromDir);
  if (installed !== null) {
    return toForward(installed);
  }
  const workspaceRoot = workspaceRootOf(fromDir);
  if (workspaceRoot === null) {
    return undefined;
  }
  const workspace = readWorkspacePackages(workspaceRoot).get(name);
  return workspace === undefined ? undefined : toForward(realpathSync(workspace));
}

export type InstalledRegistryResolution =
  | { readonly kind: "absent" }
  | { readonly kind: "invalid" }
  | {
      readonly kind: "installed";
      readonly root: string;
      readonly name: string;
      readonly version: string;
      readonly target: string | undefined;
    };

const REGISTRY_PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

const comparablePath = (path: string): string => {
  const forward = toForward(path);
  return process.platform === "win32" ? forward.toLowerCase() : forward;
};

function pathInside(parent: string, child: string): boolean {
  const root = comparablePath(parent).replace(/\/+$/, "");
  const target = comparablePath(child);
  return target === root || target.startsWith(`${root}/`);
}

function ancestorDirectories(fromDir: string): string[] {
  const out: string[] = [];
  for (let dir = resolve(fromDir); ; ) {
    out.push(dir);
    const parent = dirname(dir);
    if (parent === dir) {
      return out;
    }
    dir = parent;
  }
}

function bareImportParts(specifier: string): { readonly name: string; readonly subpath: string } | null {
  if (specifier === "" || specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(specifier) || specifier.startsWith("node:") || specifier.endsWith("/")) {
    return null;
  }
  const first = specifier.indexOf("/");
  let name: string;
  let subpath: string;
  if (specifier.startsWith("@")) {
    const second = first < 0 ? -1 : specifier.indexOf("/", first + 1);
    name = second < 0 ? specifier : specifier.slice(0, second);
    subpath = second < 0 ? "" : specifier.slice(second + 1);
  } else {
    name = first < 0 ? specifier : specifier.slice(0, first);
    subpath = first < 0 ? "" : specifier.slice(first + 1);
  }
  if (!REGISTRY_PACKAGE_NAME.test(name)) {
    return null;
  }
  if (subpath !== "" && subpath.split("/").some((segment) => segment === "" || segment === "." || segment === ".." || segment.includes("\\"))) {
    return null;
  }
  return { name, subpath };
}

const isDeclarationFile = (file: string): boolean => /\.d\.[cm]?ts$/i.test(file);
const RUNTIME_INDEX_FILES = ["index.ts", "index.tsx", "index.js", "index.jsx", "index.mts", "index.cts", "index.mjs", "index.cjs"] as const;
const TYPE_INDEX_FILES = [...RUNTIME_INDEX_FILES, "index.d.ts"] as const;

/** Resolve a package-relative target inside the real package root; exports targets must start with `./`. */
function insidePackage(packageRoot: string, target: string, strict: boolean): string | undefined {
  if (strict) {
    if (!target.startsWith("./")) {
      return undefined;
    }
  } else if (isAbsoluteSpecifier(target) || target.startsWith("/") || target.startsWith("\\")) {
    return undefined;
  }
  const file = resolveFile(join(packageRoot, target));
  if (file === null) {
    return undefined;
  }
  const resolved = toForward(realpathSync(file));
  return pathInside(packageRoot, resolved) ? resolved : undefined;
}

/** Whether a package-relative manifest target leaves the package (absolute, lexical escape or symlink). */
function escapesPackageTarget(packageRoot: string, target: string, strict: boolean): boolean {
  if (strict) {
    if (!target.startsWith("./")) {
      return true;
    }
  } else if (isAbsoluteSpecifier(target) || target.startsWith("/") || target.startsWith("\\")) {
    return true;
  }
  const candidate = resolve(packageRoot, target);
  if (!pathInside(packageRoot, candidate)) {
    return true;
  }
  const file = resolveFile(candidate);
  if (file === null) {
    return false;
  }
  return !pathInside(packageRoot, toForward(realpathSync(file)));
}

/** The no-exports root entry: type-only imports prefer `types`, value imports prefer `main` and never a declaration file. */
function manifestRootEntry(packageRoot: string, manifest: PackageManifest, typeOnly: boolean): string | undefined {
  if (typeOnly && typeof manifest.types === "string") {
    if (escapesPackageTarget(packageRoot, manifest.types, false)) {
      return undefined;
    }
    const resolved = insidePackage(packageRoot, manifest.types, false);
    if (resolved !== undefined) {
      return resolved;
    }
  }
  if (typeof manifest.main === "string") {
    if (escapesPackageTarget(packageRoot, manifest.main, false)) {
      return undefined;
    }
    const resolved = insidePackage(packageRoot, manifest.main, false);
    if (resolved !== undefined) {
      return !typeOnly && isDeclarationFile(resolved) ? undefined : resolved;
    }
  }
  for (const index of typeOnly ? TYPE_INDEX_FILES : RUNTIME_INDEX_FILES) {
    const resolved = insidePackage(packageRoot, `./${index}`, false);
    if (resolved !== undefined) {
      return resolved;
    }
  }
  return undefined;
}

/** The exact public target a registry package exports for one subpath, authoritative on `exports` and contained in the real package root. */
function installedPublicTarget(packageRoot: string, manifest: PackageManifest, subpath: string, typeOnly: boolean): string | undefined {
  if (manifest.exports !== undefined && manifest.exports !== null) {
    const target = resolveExports(manifest.exports, subpath, typeOnly);
    if (target === null) {
      return undefined;
    }
    const resolved = insidePackage(packageRoot, target, true);
    return resolved !== undefined && !typeOnly && isDeclarationFile(resolved) ? undefined : resolved;
  }
  if (subpath !== "") {
    return undefined;
  }
  return manifestRootEntry(packageRoot, manifest, typeOnly);
}

type InstalledLocation = { readonly kind: "direct" } | { readonly kind: "store"; readonly entry: string };

function installedLocation(locationAncestors: readonly string[], nameParts: readonly string[], real: string): InstalledLocation | null {
  for (const dir of locationAncestors) {
    const direct = join(dir, "node_modules", ...nameParts);
    if (comparablePath(real) === comparablePath(direct)) {
      return { kind: "direct" };
    }
    const bun = join(dir, "node_modules", ".bun");
    if (!pathInside(bun, real) || comparablePath(real) === comparablePath(bun)) {
      continue;
    }
    const bunPrefix = `${toForward(bun).replace(/\/+$/, "")}/`;
    const realForward = toForward(real);
    if (!realForward.toLowerCase().startsWith(bunPrefix.toLowerCase())) {
      continue;
    }
    const parts = realForward.slice(bunPrefix.length).split("/");
    if (parts.length < 3 || parts[1] !== "node_modules") {
      continue;
    }
    if (parts.slice(2).join("/").toLowerCase() !== nameParts.join("/").toLowerCase()) {
      continue;
    }
    return { kind: "store", entry: parts[0]! };
  }
  return null;
}

function storeEntryMatches(entry: string, name: string, version: string): boolean {
  const base = `${name.replaceAll("/", "+")}@${version}`;
  if (entry === base) {
    return true;
  }
  return entry.startsWith(`${base}+`) && /^[0-9a-f]+$/i.test(entry.slice(base.length + 1));
}

/**
 * Resolve a bare third-party specifier to a genuinely installed package under an ancestor node_modules
 * (a direct package directory or a Bun store symlink), independently of tsconfig aliases and workspace maps.
 * The result is `invalid` when a nearer node_modules entry exists but is not that canonical installed package.
 */
export function resolveInstalledThirdParty(fromRoot: string, specifier: string, typeOnly = false): InstalledRegistryResolution {
  const parts = bareImportParts(specifier);
  if (parts === null) {
    return { kind: "absent" };
  }
  const ancestors = ancestorDirectories(fromRoot);
  const realAncestors = ancestors.map((dir) => {
    try {
      return toForward(realpathSync(dir));
    } catch {
      return toForward(dir);
    }
  });
  const locationAncestors = [...new Set([...ancestors.map((path) => toForward(path)), ...realAncestors])];
  const nameParts = parts.name.split("/");
  for (const dir of ancestors) {
    const candidate = join(dir, "node_modules", ...nameParts);
    let stat;
    try {
      stat = lstatSync(candidate, { throwIfNoEntry: false });
    } catch {
      return { kind: "invalid" };
    }
    if (stat === undefined) {
      continue;
    }
    if (!stat.isDirectory() && !stat.isSymbolicLink()) {
      return { kind: "invalid" };
    }
    let real: string;
    try {
      real = toForward(realpathSync(candidate));
    } catch {
      return { kind: "invalid" };
    }
    if (!isDirectory(real)) {
      return { kind: "invalid" };
    }
    const location = installedLocation(locationAncestors, nameParts, real);
    if (location === null) {
      return { kind: "invalid" };
    }
    const manifestPath = join(real, "package.json");
    if (!isFile(manifestPath)) {
      return { kind: "invalid" };
    }
    const manifestReal = toForward(realpathSync(manifestPath));
    if (!pathInside(real, manifestReal)) {
      return { kind: "invalid" };
    }
    let manifest: PackageManifest;
    try {
      manifest = JSON.parse(readFileSync(manifestReal, "utf8")) as PackageManifest;
    } catch {
      return { kind: "invalid" };
    }
    if (manifest.name !== parts.name) {
      return { kind: "invalid" };
    }
    if (typeof manifest.version !== "string" || manifest.version.length === 0) {
      return { kind: "invalid" };
    }
    if (location.kind === "store" && !storeEntryMatches(location.entry, parts.name, manifest.version)) {
      return { kind: "invalid" };
    }
    return {
      kind: "installed",
      root: real,
      name: parts.name,
      version: manifest.version,
      target: installedPublicTarget(real, manifest, parts.subpath, typeOnly),
    };
  }
  return { kind: "absent" };
}

/** The real root of the nearest package declaring `name`, else undefined. */
export function packageRootNamed(file: string, name: string): string | undefined {
  let dir = dirname(file);
  for (;;) {
    const manifest = join(dir, "package.json");
    if (isFile(manifest)) {
      let parsed: PackageManifest;
      try {
        parsed = JSON.parse(readFileSync(manifest, "utf8")) as PackageManifest;
      } catch {
        return undefined;
      }
      return parsed.name === name ? toForward(realpathSync(dir)) : undefined;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}

/** Resolve a package directory plus subpath to a real file and the owner name. */
function resolvePackage(pkgDir: string, subpath: string, typeOnly: boolean): Resolution {
  const real = realpathSync(pkgDir);
  const manifest = JSON.parse(readFileSync(join(real, "package.json"), "utf8")) as PackageManifest;
  const owner = typeof manifest.name === "string" && manifest.name.length > 0 ? manifest.name : undefined;
  let resolved: string | undefined;
  if (manifest.exports !== undefined && manifest.exports !== null) {
    const target = resolveExports(manifest.exports, subpath, typeOnly);
    resolved = realOf(target === null ? null : resolveFile(join(real, target)));
    if (resolved === undefined) {
      resolved = realOf(resolveFile(join(real, subpath)));
    }
  } else if (subpath === "") {
    resolved = manifestRootEntry(toForward(real), manifest, typeOnly);
  } else {
    resolved = realOf(resolveFile(join(real, subpath)));
  }
  if (resolved !== undefined && !typeOnly && isDeclarationFile(resolved)) {
    resolved = undefined;
  }
  return { resolved: resolved === undefined ? undefined : toForward(resolved), owner };
}

// ---------------------------------------------------------------------------
// Specifier resolution
// ---------------------------------------------------------------------------

function resolveRelative(specifier: string, fromFile: string): Resolution {
  const base = resolve(dirname(fromFile), specifier);
  const file = resolveFile(base);
  if (file === null) {
    return {}; // a relative target that does not exist: reported, not resolved
  }
  const real = realpathSync(file);
  return { resolved: toForward(real), owner: ownerOfFile(real), origin: "relative" };
}

function resolveAbsolute(specifier: string): Resolution {
  const file = resolveFile(resolve(specifier));
  if (file === null) {
    return {};
  }
  const real = realpathSync(file);
  return { resolved: toForward(real), owner: ownerOfFile(real), origin: "absolute" };
}

function resolveBare(specifier: string, fromFile: string, ctx: ResolutionContext, typeOnly: boolean): Resolution {
  const viaPaths = resolveTsconfigPath(ctx, specifier);
  if (viaPaths !== null) {
    const real = realpathSync(viaPaths);
    return { resolved: toForward(real), owner: ownerOfFile(real), origin: "tsconfig-path" };
  }
  const { name, subpath } = splitPackageSpecifier(specifier);
  const installed = findPackageDir(name, dirname(fromFile));
  if (installed !== null) {
    return { ...resolvePackage(installed, subpath, typeOnly), origin: "node_modules" };
  }
  const workspace = ctx.workspaceByName.get(name);
  if (workspace !== undefined) {
    return { ...resolvePackage(workspace, subpath, typeOnly), origin: "workspace" };
  }
  return {};
}

function isAbsoluteSpecifier(specifier: string): boolean {
  return specifier.startsWith("/") || specifier.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(specifier);
}

function resolveSpecifier(specifier: string, fromFile: string, ctx: ResolutionContext, typeOnly: boolean): Resolution {
  if (specifier.startsWith("node:")) {
    return {}; // a Node builtin: no file and no package owner
  }
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    return resolveRelative(specifier, fromFile);
  }
  if (isAbsoluteSpecifier(specifier)) {
    return resolveAbsolute(specifier);
  }
  return resolveBare(specifier, fromFile, ctx, typeOnly);
}

// ---------------------------------------------------------------------------
// Consumer settings (tsconfig paths and workspace packages)
// ---------------------------------------------------------------------------

/** The nearest ancestor package.json that declares a Bun workspace, else null. */
function workspaceRootOf(root: string): string | null {
  let dir = resolve(root);
  for (;;) {
    const manifest = join(dir, "package.json");
    if (isFile(manifest)) {
      const parsed = JSON.parse(readFileSync(manifest, "utf8")) as PackageManifest;
      if (Array.isArray(parsed.workspaces)) {
        return dir;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

/** Map every workspace package `name` to its directory (from `workspaces` globs and the known layout roots). */
function readWorkspacePackages(workspaceRoot: string): Map<string, string> {
  const map = new Map<string, string>();
  const root = JSON.parse(readFileSync(join(workspaceRoot, "package.json"), "utf8")) as PackageManifest;
  const patterns = Array.isArray(root.workspaces) ? root.workspaces.filter((entry): entry is string => typeof entry === "string") : [];
  const standardRoots = new Set<string>(WORKSPACE_ROOTS);
  for (const pattern of patterns) {
    const trimmed = pattern.replace(/\/\*$/, "");
    if (standardRoots.has(trimmed)) {
      continue; // covered by workspaceFolders below, even before the root workspaces list is updated
    }
    const dir = join(workspaceRoot, trimmed);
    if (!isDirectory(dir)) {
      continue;
    }
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) {
        continue;
      }
      const manifest = join(dir, entry.name, "package.json");
      if (!isFile(manifest)) {
        continue;
      }
      let name: unknown;
      try {
        name = (JSON.parse(readFileSync(manifest, "utf8")) as PackageManifest).name;
      } catch {
        continue; // a broken unrelated package manifest surfaces when it is actually imported
      }
      if (typeof name === "string" && name.length > 0) {
        map.set(name, resolve(dir, entry.name));
      }
    }
  }
  for (const { path } of workspaceFolders(workspaceRoot)) {
    const manifest = join(path, "package.json");
    if (!isFile(manifest)) {
      continue;
    }
    let name: unknown;
    try {
      name = (JSON.parse(readFileSync(manifest, "utf8")) as PackageManifest).name;
    } catch {
      continue; // a broken unrelated package manifest surfaces when it is actually imported
    }
    if (typeof name === "string" && name.length > 0) {
      map.set(name, resolve(path));
    }
  }
  return map;
}

/** Collect the `paths` aliases and base directory of the consumer's tsconfigs. */
function loadTsconfigPaths(
  root: string,
  workspaceRoot: string | null,
): { readonly mappings: PathMapping[]; readonly baseDir: string } {
  const files: string[] = [];
  if (workspaceRoot !== null) {
    files.push(join(workspaceRoot, "tsconfig.base.json"), join(workspaceRoot, "tsconfig.json"));
  }
  files.push(join(root, "tsconfig.json"));
  const mappings: PathMapping[] = [];
  let baseDir = workspaceRoot ?? root;
  for (const file of files) {
    if (!isFile(file)) {
      continue;
    }
    const config = ts.parseConfigFileTextToJson(file, readFileSync(file, "utf8"));
    if (config.error) throw Error(file + ": " + config.error.messageText);
    const parsed = config.config as { readonly compilerOptions?: { readonly paths?: unknown; readonly baseUrl?: unknown } };
    const options = parsed.compilerOptions;
    if (options === undefined) {
      continue;
    }
    if (typeof options.baseUrl === "string") {
      baseDir = resolve(dirname(file), options.baseUrl);
    } else {
      baseDir = dirname(file);
    }
    if (options.paths !== null && typeof options.paths === "object") {
      for (const [pattern, targets] of Object.entries(options.paths as Readonly<Record<string, unknown>>)) {
        if (Array.isArray(targets)) {
          mappings.push({ pattern, targets: targets.filter((entry): entry is string => typeof entry === "string").map(entry => resolve(baseDir, entry)) });
        }
      }
    }
  }
  return { mappings, baseDir };
}

/** Resolve a specifier through the tsconfig `paths` aliases, else null. */
function resolveTsconfigPath(ctx: ResolutionContext, specifier: string): string | null {
  for (const { pattern, targets } of ctx.pathMappings) {
    const star = pattern.indexOf("*");
    if (star < 0) {
      if (pattern !== specifier) {
        continue;
      }
      for (const target of targets) {
        const file = resolveFile(resolve(ctx.baseDir, target));
        if (file !== null) {
          return file;
        }
      }
    } else {
      const prefix = pattern.slice(0, star);
      const suffix = pattern.slice(star + 1);
      if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) {
        continue;
      }
      const captured = specifier.slice(prefix.length, specifier.length - suffix.length);
      for (const target of targets) {
        const file = resolveFile(resolve(ctx.baseDir, target.replace("*", captured)));
        if (file !== null) {
          return file;
        }
      }
    }
  }
  return null;
}

function buildContext(root: string): ResolutionContext {
  const workspaceRoot = workspaceRootOf(root);
  const workspaceByName = workspaceRoot === null ? new Map<string, string>() : readWorkspacePackages(workspaceRoot);
  const { mappings, baseDir } = loadTsconfigPaths(root, workspaceRoot);
  return { workspaceRoot, workspaceByName, pathMappings: mappings, baseDir };
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Scan the package at `root` and return one {@link Finding} per module
 * reference, ordered by file and then source position.
 */
export function scan(root: string, onSource?: (source: ts.SourceFile) => void): Finding[] {
  const absRoot = resolve(root);
  if (!isDirectory(absRoot)) {
    throw new Error(`plugin-lint: ${root} is not a directory`);
  }
  const ctx = buildContext(absRoot);
  const findings: Finding[] = [];
  const cache = new Map<string, Resolution>();
  for (const abs of collectSourceFiles(absRoot)) {
    const rel = toForward(relative(absRoot, abs));
    const text = readFileSync(abs, "utf8");
    const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, scriptKindFor(abs));
    onSource?.(source);
    const raw = collectFindings(rel, source).sort((a, b) => a.pos - b.pos);
    for (const ref of raw) {
      const key = dirname(abs) + "::" + ref.specifier + (ref.typeOnly ? "::type" : "");
      const resolution = cache.get(key) ?? (ref.computed ? {} : resolveSpecifier(ref.specifier, abs, ctx, ref.typeOnly));
      cache.set(key, resolution);
      findings.push({
        file: ref.file,
        line: ref.line,
        specifier: ref.specifier,
        form: ref.form,
        typeOnly: ref.typeOnly,
        computed: ref.computed,
        ...(resolution.resolved === undefined ? {} : { resolved: resolution.resolved }),
        ...(resolution.owner === undefined ? {} : { owner: resolution.owner }),
        ...(resolution.origin === undefined ? {} : { origin: resolution.origin }),
      });
    }
  }
  findings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  return findings;
}
