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
 * `node_modules` chain, then the workspace `packages/*` and `apps/*` mapping,
 * so the scanner works both with and without an installed tree.
 */

import { readdirSync, readFileSync, realpathSync, statSync, type Dirent } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import ts from "typescript-ast";

import type { Finding } from "./Types";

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

/** Conditions considered, in order, when a package `exports` entry is an object. */
const CONDITION_ORDER = ["default", "import", "require", "node", "repo", "types", "browser", "development", "production", "module"] as const;

type PackageManifest = {
  readonly name?: unknown;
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

type Resolution = { readonly resolved?: string; readonly owner?: string };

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

/** The wildcard capture when a `./*` export pattern matches a subpath key, else null. */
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

/** The string target of an `exports` value (string, conditions object or array). */
function conditionTarget(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const target = conditionTarget(item);
      if (target !== null) {
        return target;
      }
    }
    return null;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Readonly<Record<string, unknown>>;
    for (const key of CONDITION_ORDER) {
      const target = conditionTarget(record[key]);
      if (target !== null) {
        return target;
      }
    }
    for (const [key, item] of Object.entries(record)) {
      if (key === "default") {
        continue;
      }
      const target = conditionTarget(item);
      if (target !== null) {
        return target;
      }
    }
  }
  return null;
}

/** Resolve a subpath to a target string via the package `exports` map, else null. */
function resolveExports(exports: unknown, subpath: string): string | null {
  if (typeof exports === "string") {
    return subpath === "" ? exports : null;
  }
  if (exports === null || exports === undefined) {
    return null;
  }
  if (Array.isArray(exports)) {
    for (const item of exports) {
      const target = resolveExports(item, subpath);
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
    const target = conditionTarget(record[key]);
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
    const target = conditionTarget(value);
    if (typeof target === "string") {
      return target.replace("*", captured);
    }
  }
  return null;
}

/** The real path of a package's public root entry (`exports["."]` or the `main`/`types` fallback), else undefined. */
export function publicPackageEntry(packageRoot: string): string | undefined {
  const real = realpathSync(packageRoot);
  const manifest = JSON.parse(readFileSync(join(real, "package.json"), "utf8")) as PackageManifest;
  const target = resolveExports(manifest.exports, "");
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
function resolvePackage(pkgDir: string, subpath: string): Resolution {
  const real = realpathSync(pkgDir);
  const manifest = JSON.parse(readFileSync(join(real, "package.json"), "utf8")) as PackageManifest;
  const owner = typeof manifest.name === "string" && manifest.name.length > 0 ? manifest.name : undefined;
  const target = resolveExports(manifest.exports, subpath);
  let resolved = realOf(target === null ? null : resolveFile(join(real, target)));
  if (resolved === undefined) {
    // Packages without an `exports` map resolve the subpath as a file (or directory).
    resolved = realOf(resolveFile(join(real, subpath)));
  }
  if (resolved === undefined && subpath === "") {
    // A bare root import falls back to the declared `main` or `types` entry.
    const entry = typeof manifest.main === "string" ? manifest.main : typeof manifest.types === "string" ? manifest.types : null;
    resolved = entry === null ? undefined : realOf(resolveFile(join(real, entry)));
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
  return { resolved: toForward(real), owner: ownerOfFile(real) };
}

function resolveAbsolute(specifier: string): Resolution {
  const file = resolveFile(resolve(specifier));
  if (file === null) {
    return {};
  }
  const real = realpathSync(file);
  return { resolved: toForward(real), owner: ownerOfFile(real) };
}

function resolveBare(specifier: string, fromFile: string, ctx: ResolutionContext): Resolution {
  const viaPaths = resolveTsconfigPath(ctx, specifier);
  if (viaPaths !== null) {
    const real = realpathSync(viaPaths);
    return { resolved: toForward(real), owner: ownerOfFile(real) };
  }
  const { name, subpath } = splitPackageSpecifier(specifier);
  const installed = findPackageDir(name, dirname(fromFile));
  if (installed !== null) {
    return resolvePackage(installed, subpath);
  }
  const workspace = ctx.workspaceByName.get(name);
  if (workspace !== undefined) {
    return resolvePackage(workspace, subpath);
  }
  return {};
}

function isAbsoluteSpecifier(specifier: string): boolean {
  return specifier.startsWith("/") || specifier.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(specifier);
}

function resolveSpecifier(specifier: string, fromFile: string, ctx: ResolutionContext): Resolution {
  if (specifier.startsWith("node:")) {
    return {}; // a Node builtin: no file and no package owner
  }
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    return resolveRelative(specifier, fromFile);
  }
  if (isAbsoluteSpecifier(specifier)) {
    return resolveAbsolute(specifier);
  }
  return resolveBare(specifier, fromFile, ctx);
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

/** Map every workspace package `name` to its directory (from `workspaces` globs). */
function readWorkspacePackages(workspaceRoot: string): Map<string, string> {
  const map = new Map<string, string>();
  const root = JSON.parse(readFileSync(join(workspaceRoot, "package.json"), "utf8")) as PackageManifest;
  const patterns = Array.isArray(root.workspaces) ? root.workspaces.filter((entry): entry is string => typeof entry === "string") : [];
  for (const pattern of patterns) {
    const dir = join(workspaceRoot, pattern.replace(/\/\*$/, ""));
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
export function scan(root: string): Finding[] {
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
    const raw = collectFindings(rel, source).sort((a, b) => a.pos - b.pos);
    for (const ref of raw) {
      const key = dirname(abs) + "::" + ref.specifier;
      const resolution = cache.get(key) ?? (ref.computed ? {} : resolveSpecifier(ref.specifier, abs, ctx));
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
      });
    }
  }
  findings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  return findings;
}
