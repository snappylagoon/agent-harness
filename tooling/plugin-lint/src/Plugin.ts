import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { packageRootNamed, publicPackageEntry, resolveInstalledThirdParty, resolvePackageRootFrom, scan } from "./Scan";
import type { Diagnostic, Finding } from "./Types";

/**
 * The one public entry a plugin imports to author a plugin. It re-exports the
 * kernel surface and the clock seam; the internal engine packages behind it
 * (`@agent-harness/kernel`, `@agent-harness/core`) are private and never
 * published, so an extracted plugin imports this name and nothing else from the
 * engine scope.
 */
import { SDK_PACKAGE, ENGINE_SCOPE } from "./Names";
export { SDK_PACKAGE };

/**
 * The rule identifiers `lintPlugin` reports. Kept as exported constants so the
 * guard test, the engine boundary checker and the coordinator's baselines share
 * one spelling.
 */
export const RULES = {
  /** A plugin imports an engine implementation package (core, kernel, host, sessions, ...). */
  importEngine: "plugin-import-engine",
  /** A plugin imports another plugin implementation (`@agent-harness/plugin-*`). */
  importPlugin: "plugin-import-plugin",
  /** A plugin reaches a private subpath of the public SDK or a contract package. */
  privateSubpath: "plugin-private-subpath",
  /** A plugin imports its own package by name instead of by relative path. */
  importSelf: "plugin-import-self",
  /** A plugin imports a third-party package it never declared. */
  undeclaredImport: "plugin-undeclared-import",
  /** A plugin relies on a dev-only package from production code. */
  devOnlyImport: "plugin-dev-only-import",
  /** A relative, aliased or symlinked import resolves outside the package root. */
  importOutsideRoot: "plugin-import-outside-root",
  /** A plugin imports an absolute machine path. */
  importAbsolute: "plugin-import-absolute",
  /** An unresolvable computed module load in production code. */
  importComputed: "plugin-import-computed",
  /** A specifier that cannot be resolved at all. */
  importUnresolved: "plugin-import-unresolved",
  /** A package.json export points at a file that does not exist. */
  missingExport: "plugin-missing-export",
  /** A package.json export types target is missing. */
  brokenTypes: "plugin-broken-types",
  /** A package.json export exists only under the monorepo `repo` condition. */
  repoOnlyExport: "plugin-repo-only-export",
  /** A tsconfig inherits from, aliases into, or includes files outside the package. */
  configEscape: "plugin-config-escape",
  /** The vendored plugin SDK dev artifact is missing or is not the SDK. */
  vendorSdk: "plugin-vendor-sdk",
} as const;

export type Rule = (typeof RULES)[keyof typeof RULES];

/**
 * Approved versioned contract exports a plugin may import in addition to the
 * public SDK. Empty today: the SDK is the only public surface. The coordinator
 * extends this set as stable contracts are cut from the engine libraries; a
 * plugin cannot grant itself an exception.
 */
const APPROVED_CONTRACTS: ReadonlySet<string> = new Set();

/** The parts of a package.json the import policy and the surface checks read. */
export type PluginPackageInfo = {
  readonly name: string;
  readonly exports: Readonly<Record<string, unknown>>;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly peerDependencies: Readonly<Record<string, string>>;
  readonly optionalDependencies: Readonly<Record<string, string>>;
};

function dependencyMap(pkg: Readonly<Record<string, unknown>>, key: string): Readonly<Record<string, string>> {
  const value = pkg[key];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [name, range] of Object.entries(value as Readonly<Record<string, unknown>>)) {
    if (typeof range === "string") {
      out[name] = range;
    }
  }
  return out;
}

export function readPluginPackage(root: string): PluginPackageInfo {
  const file = join(root, "package.json");
  if (!existsSync(file)) {
    throw new Error(`no package.json in ${root}`);
  }
  const pkg = JSON.parse(readFileSync(file, "utf8")) as Readonly<Record<string, unknown>>;
  const name = pkg["name"];
  if (typeof name !== "string" || name.length === 0) {
    throw new Error(`package.json of ${root} has no "name"`);
  }
  const rawExports = pkg["exports"];
  const exportsMap =
    typeof rawExports === "object" && rawExports !== null && !Array.isArray(rawExports)
      ? (rawExports as Readonly<Record<string, unknown>>)
      : {};
  return {
    name,
    exports: exportsMap,
    dependencies: dependencyMap(pkg, "dependencies"),
    devDependencies: dependencyMap(pkg, "devDependencies"),
    peerDependencies: dependencyMap(pkg, "peerDependencies"),
    optionalDependencies: dependencyMap(pkg, "optionalDependencies"),
  };
}

function isBuiltin(specifier: string): boolean {
  return /^(node|bun):/.test(specifier);
}

function isRelativeSpecifier(specifier: string): boolean {
  return specifier === "." || specifier === ".." || specifier.startsWith("./") || specifier.startsWith("../");
}

function isAbsoluteSpecifier(specifier: string): boolean {
  return specifier.startsWith("/") || specifier.startsWith("file:") || /^[A-Za-z]:[\\/]/.test(specifier) || specifier.startsWith("\\\\");
}

function bareName(specifier: string): string {
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  const slash = specifier.indexOf("/");
  return slash < 0 ? specifier : specifier.slice(0, slash);
}

function ownerOf(specifier: string, owner: string | undefined): string {
  if (owner !== undefined) {
    return owner;
  }
  if (isRelativeSpecifier(specifier) || isAbsoluteSpecifier(specifier)) {
    return "";
  }
  return bareName(specifier);
}

/** A file that runs only during development: tests, build scripts and tooling. */
function isDevFile(file: string): boolean {
  const slash = file.replaceAll("\\", "/");
  if (/\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(slash)) {
    return true;
  }
  if (/^(?:tests?|__tests__|specs?|e2e|scripts|build)(?:\/|$)/.test(slash)) {
    return true;
  }
  return /(?:^|\/)(?:tests?|__tests__|specs?|e2e)(?:\/|$)/.test(slash);
}

function normalizedPath(path: string): string {
  const forward = path.replaceAll("\\", "/");
  return process.platform === "win32" ? forward.toLowerCase() : forward;
}

/**
 * Whether the already-resolved real file `target` lives inside `root`. The
 * contract guarantees `Finding.resolved` is a real (symlink-resolved) absolute
 * file; only the root itself needs realpath-ing here. Comparison is case- and
 * separator-insensitive on Windows.
 */
function isInsideRoot(root: string, target: string): boolean {
  let realRoot = normalizedPath(realpathSync(root)).replace(/\/+$/, "");
  if (realRoot === "") {
    realRoot = "/";
  }
  const realTarget = normalizedPath(target);
  return realTarget === realRoot || realTarget.startsWith(`${realRoot}/`);
}

/**
 * The real public root entry of the SDK a plugin may import: resolved from the
 * plugin root by node_modules/workspace lookup alone, so a tsconfig alias
 * cannot substitute another same-named SDK. A vendored SDK inside the plugin
 * folder is the fallback when no canonical package is installed.
 */
function sdkPublicEntry(root: string, finding: Finding, canonical: string | undefined): string | undefined {
  if (canonical !== undefined) {
    return publicPackageEntry(canonical, finding.typeOnly);
  }
  if (finding.resolved === undefined || !isInsideRoot(root, finding.resolved)) {
    return undefined;
  }
  const vendored = packageRootNamed(finding.resolved, SDK_PACKAGE);
  return vendored === undefined ? undefined : publicPackageEntry(vendored, finding.typeOnly);
}

/** A semver range acceptable as a registry third-party declaration; protocol and path specs are not. */
function registryRange(range: string): boolean {
  const trimmed = range.trim();
  if (trimmed === "" || /[:/\\]/.test(trimmed)) {
    return false;
  }
  return true;
}

function satisfiesRange(version: string, range: string): boolean {
  if (!registryRange(range)) {
    return false;
  }
  try {
    return Bun.semver.satisfies(version, range);
  } catch {
    return false;
  }
}

/** The runtime range, or a dev range for a dev-only file, that declares a third-party package. */
function thirdPartyRange(pkg: PluginPackageInfo, name: string, file: string): string | undefined {
  const runtime = pkg.dependencies[name] ?? pkg.peerDependencies[name] ?? pkg.optionalDependencies[name];
  if (runtime !== undefined) {
    return runtime;
  }
  const dev = pkg.devDependencies[name];
  return dev !== undefined && isDevFile(file) ? dev : undefined;
}

type ThirdPartyDecision = "allow" | "fallthrough" | Diagnostic;

/**
 * A declared third-party bare import is allowed outside the plugin folder only when it is the exact
 * public entry of the canonical package installed under an ancestor node_modules (direct or Bun store),
 * with a matching declared semver range. Everything else keeps the existing diagnostics.
 */
function decideThirdParty(root: string, pkg: PluginPackageInfo, finding: Finding, owner: string, name: string): ThirdPartyDecision {
  const declared = thirdPartyRange(pkg, name, finding.file);
  if (declared === undefined) {
    return "fallthrough";
  }
  const reject = (fix: string): ThirdPartyDecision => {
    if (finding.resolved === undefined) {
      return diagnostic(RULES.importUnresolved, finding, owner, "declare and install the package, or fix the specifier");
    }
    return isInsideRoot(root, finding.resolved)
      ? diagnostic(RULES.privateSubpath, finding, owner, fix)
      : diagnostic(RULES.importOutsideRoot, finding, owner, "keep every import inside the package folder; use a declared dependency instead of reaching sibling source");
  };
  const installed = resolveInstalledThirdParty(root, finding.specifier, finding.typeOnly);
  if (installed.kind === "absent") {
    if (finding.resolved !== undefined && isInsideRoot(root, finding.resolved)) {
      return reject(`import the installed package through its public entry ${name} only`);
    }
    return "fallthrough";
  }
  if (installed.kind === "invalid") {
    return reject(`the installed package ${name} is not the declared dependency; reinstall it or use its public entry`);
  }
  if (finding.origin !== "node_modules") {
    return reject(`resolve the installed dependency ${name} through node_modules, not a path or workspace alias`);
  }
  if (owner !== installed.name || !satisfiesRange(installed.version, declared)) {
    return reject(`the installed package ${installed.name}@${installed.version} does not satisfy the declared dependency; reinstall it or use its public entry`);
  }
  if (installed.target === undefined) {
    return reject(`import the installed package through its public entry ${name} only`);
  }
  if (finding.resolved === undefined) {
    return diagnostic(RULES.importUnresolved, finding, owner, "declare and install the package, or fix the specifier");
  }
  if (installed.target === undefined || normalizedPath(installed.target) !== normalizedPath(finding.resolved)) {
    return reject(`import the installed package through its public entry ${name} only`);
  }
  return "allow";
}

function diagnostic(rule: Rule, finding: Finding, owner: string, fix: string): Diagnostic {
  return { rule, file: finding.file, line: finding.line, specifier: finding.specifier, owner, fix, form: finding.form };
}

function classify(
  root: string,
  pkg: PluginPackageInfo,
  finding: Finding,
  runtime: ReadonlySet<string>,
  dev: ReadonlySet<string>,
): Diagnostic | null {
  const specifier = finding.specifier;
  const owner = ownerOf(specifier, finding.owner);

  if (finding.computed) {
    if (isDevFile(finding.file)) {
      return null;
    }
    return diagnostic(RULES.importComputed, finding, "", "replace the computed module load with a static import of a declared dependency");
  }

  if (isBuiltin(specifier)) {
    return null;
  }

  if (isAbsoluteSpecifier(specifier)) {
    return diagnostic(RULES.importAbsolute, finding, owner, "import from inside the package with a relative path");
  }

  // The SDK boundary comes first: only the declared bare public root of the
  // canonical SDK package (or a vendored copy inside the plugin) is allowed.
  // Deep subpaths, wrong owners and private targets stay violations.
  if (finding.owner === SDK_PACKAGE && (specifier === SDK_PACKAGE || specifier.startsWith(`${SDK_PACKAGE}/`))) {
    if (specifier !== SDK_PACKAGE) {
      return diagnostic(RULES.privateSubpath, finding, finding.owner, `import the SDK through its public entry ${SDK_PACKAGE} only`);
    }
    const canonical = resolvePackageRootFrom(root, SDK_PACKAGE);
    const entry = sdkPublicEntry(root, finding, canonical);
    if (finding.resolved !== undefined) {
      if (entry === undefined || normalizedPath(entry) !== normalizedPath(finding.resolved)) {
        return isInsideRoot(root, finding.resolved)
          ? diagnostic(RULES.privateSubpath, finding, finding.owner, `import the SDK through its public entry ${SDK_PACKAGE} only`)
          : diagnostic(RULES.importOutsideRoot, finding, finding.owner, "keep every import inside the package folder; use a declared dependency instead of reaching sibling source");
      }
    } else if (canonical !== undefined) {
      return diagnostic(RULES.importUnresolved, finding, SDK_PACKAGE, "the SDK package has no public root entry here; fix its exports or the import");
    }
    if (!pkg.peerDependencies[SDK_PACKAGE] && !isDevFile(finding.file)) {
      return diagnostic(RULES.undeclaredImport, finding, SDK_PACKAGE, "declare the SDK as a peer dependency");
    }
    return null;
  }

  // Declared third-party bare imports may resolve outside the plugin folder
  // only when they are the exact public entry of the canonical installed package.
  if (!isRelativeSpecifier(specifier)) {
    const name = bareName(specifier);
    if (name !== SDK_PACKAGE && !name.startsWith(ENGINE_SCOPE) && name !== pkg.name) {
      const third = decideThirdParty(root, pkg, finding, owner, name);
      if (third === "allow") {
        return null;
      }
      if (typeof third !== "string") {
        return third;
      }
    }
  }

  // Source containment: a relative escape, a tsconfig alias or a symlink that
  // reaches sibling source all resolve to a real path outside the package root.
  if (finding.resolved !== undefined && !isInsideRoot(root, finding.resolved)) {
    return diagnostic(
      RULES.importOutsideRoot,
      finding,
      owner,
      "keep every import inside the package folder; use a declared dependency instead of reaching sibling source",
    );
  }

  if (isRelativeSpecifier(specifier)) {
    if (finding.resolved === undefined) {
      return diagnostic(RULES.importUnresolved, finding, "", "resolve the relative import to a file inside the package");
    }
    return null; // own module
  }

  // Bare package specifier.
  if (finding.owner === undefined) {
    return diagnostic(RULES.importUnresolved, finding, owner, "declare and install the package, or fix the specifier");
  }
  if (finding.owner === pkg.name) {
    return diagnostic(RULES.importSelf, finding, finding.owner, "import your own module by relative path, never by package name");
  }
  if (finding.owner === SDK_PACKAGE) {
    if (specifier !== SDK_PACKAGE && specifier !== `${SDK_PACKAGE}/`) {
      return diagnostic(RULES.privateSubpath, finding, finding.owner, `import the SDK through its public entry ${SDK_PACKAGE} only`);
    }
    if (!pkg.peerDependencies[SDK_PACKAGE] && !isDevFile(finding.file)) {
      return diagnostic(RULES.undeclaredImport, finding, SDK_PACKAGE, "declare the SDK as a peer dependency");
    }
    return null;
  }
  if (finding.owner.startsWith(ENGINE_SCOPE)) {
    if (finding.owner.startsWith(`${ENGINE_SCOPE}plugin-`)) {
      return diagnostic(RULES.importPlugin, finding, finding.owner, "a plugin may not import another plugin implementation");
    }
    if (APPROVED_CONTRACTS.has(specifier)) {
      return null;
    }
    return diagnostic(RULES.importEngine, finding, finding.owner, "import only the public plugin SDK, not engine implementation packages");
  }

  // Third-party package.
  if (runtime.has(finding.owner)) {
    return null;
  }
  if (dev.has(finding.owner)) {
    if (isDevFile(finding.file)) {
      return null;
    }
    return diagnostic(RULES.devOnlyImport, finding, finding.owner, "move the package to dependencies, or import it only from tests and build scripts");
  }
  return diagnostic(RULES.undeclaredImport, finding, finding.owner, "declare the package in dependencies (runtime) or devDependencies (tests/build)");
}

/**
 * The pure import policy: for each finding `scan` produced, decide whether it is
 * an own module, a permitted dependency or a violation, and report the latter.
 */
export function lintFindings(root: string, pkg: PluginPackageInfo, findings: readonly Finding[]): Diagnostic[] {
  const runtime = new Set([
    ...Object.keys(pkg.dependencies),
    ...Object.keys(pkg.peerDependencies),
    ...Object.keys(pkg.optionalDependencies),
  ]);
  const dev = new Set(Object.keys(pkg.devDependencies));
  const out: Diagnostic[] = [];
  for (const finding of findings) {
    const found = classify(root, pkg, finding, runtime, dev);
    if (found !== null) {
      out.push(found);
    }
  }
  return out;
}

function packageDiag(rule: Rule, file: string, specifier: string, owner: string, fix: string): Diagnostic {
  return { rule, file, line: 1, specifier, owner, fix };
}

function isRepoOnlyCondition(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value as Readonly<Record<string, unknown>>);
  return keys.length > 0 && keys.every((key) => key === "repo");
}

type ExportTarget = { readonly kind: "types" | "runtime"; readonly file: string };

function exportTargets(value: unknown): readonly ExportTarget[] {
  if (typeof value === "string") {
    return [{ kind: "runtime", file: value }];
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const out: ExportTarget[] = [];
    for (const [condition, target] of Object.entries(value as Readonly<Record<string, unknown>>)) {
      if (typeof target !== "string") {
        continue;
      }
      if (condition === "types") {
        out.push({ kind: "types", file: target });
      } else if (condition !== "repo") {
        out.push({ kind: "runtime", file: target });
      }
    }
    return out;
  }
  return [];
}

function checkExportTargets(root: string, key: string, value: unknown, owner: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const { kind, file } of exportTargets(value)) {
    if (!file.startsWith("./") || !existsSync(resolve(root, file)) || !isInsideRoot(root, realpathSync(resolve(root, file)))) {
      out.push(
        packageDiag(
          kind === "types" ? RULES.brokenTypes : RULES.missingExport,
          "package.json",
          key,
          owner,
          kind === "types"
            ? `the types target "${file}" of export "${key}" is missing`
            : `the target "${file}" of export "${key}" is missing`,
        ),
      );
    }
  }
  return out;
}

/** The public package surface: missing exports, broken type targets and repo-only patterns. */
export function lintExports(root: string, pkg: PluginPackageInfo): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const [key, value] of Object.entries(pkg.exports)) {
    if (key.includes("*")) {
      if (isRepoOnlyCondition(value)) {
        out.push(
          packageDiag(
            RULES.repoOnlyExport,
            "package.json",
            key,
            pkg.name,
            "give the plugin concrete public entries, not a repo-only wildcard export",
          ),
        );
      }
      continue;
    }
    out.push(...checkExportTargets(root, key, value, pkg.name));
  }
  return out;
}

function stripJsonComments(text: string): string {
  return text.replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function isExternalExtends(value: string): boolean {
  if (isAbsoluteSpecifier(value)) {
    return true;
  }
  if (value.startsWith(".")) {
    return value.startsWith("..");
  }
  return value.includes("/");
}

/** Whether `candidate` and the nearest existing path on it resolve inside the real plugin root. */
function containsRealPath(root: string, candidate: string): boolean {
  if (!isInsideRoot(root, candidate)) {
    return false;
  }
  let current = resolve(candidate);
  for (;;) {
    let stat;
    try {
      stat = lstatSync(current, { throwIfNoEntry: false });
    } catch {
      stat = undefined;
      if (!/[*?]/.test(current)) {
        return false;
      }
    }
    if (stat !== undefined) {
      try {
        return isInsideRoot(root, realpathSync(current));
      } catch {
        return false;
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      return false;
    }
    current = parent;
  }
}

function resolvesOutsideRoot(root: string, baseDir: string, target: string): boolean {
  if (isAbsoluteSpecifier(target)) {
    return true;
  }
  return !containsRealPath(root, resolve(baseDir, target));
}

/** Compiler settings: no external inheritance, aliases or include patterns escaping the package. */
export function lintConfig(root: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  const file = join(root, "tsconfig.json");
  if (!existsSync(file)) {
    return out;
  }
  let config: Readonly<Record<string, unknown>>;
  try {
    config = JSON.parse(stripJsonComments(readFileSync(file, "utf8"))) as Readonly<Record<string, unknown>>;
  } catch {
    return out; // an unparseable tsconfig is the compiler's error, not the lint's
  }

  const extendsValue = config["extends"];
  if (typeof extendsValue === "string") {
    const external = isExternalExtends(extendsValue);
    const escaping = external || (extendsValue.startsWith(".") && resolvesOutsideRoot(root, root, extendsValue));
    if (escaping) {
      out.push(
        packageDiag(
          RULES.configEscape,
          "tsconfig.json",
          `extends: ${extendsValue}`,
          "",
          `keep tsconfig self-contained; do not inherit ${extendsValue}`,
        ),
      );
    }
  }

  const compilerOptions = config["compilerOptions"];
  let pathsBase = root;
  if (typeof compilerOptions === "object" && compilerOptions !== null && !Array.isArray(compilerOptions)) {
    const baseUrl = (compilerOptions as Readonly<Record<string, unknown>>)["baseUrl"];
    if (typeof baseUrl === "string") {
      if (resolvesOutsideRoot(root, root, baseUrl)) {
        out.push(packageDiag(RULES.configEscape, "tsconfig.json", `baseUrl: ${baseUrl}`, "", `keep baseUrl inside the package`));
      }
      pathsBase = resolve(root, baseUrl);
    }
    const paths = (compilerOptions as Readonly<Record<string, unknown>>)["paths"];
    if (typeof paths === "object" && paths !== null && !Array.isArray(paths)) {
      for (const [alias, targets] of Object.entries(paths as Readonly<Record<string, unknown>>)) {
        for (const target of Array.isArray(targets) ? targets : [targets]) {
          if (typeof target === "string" && resolvesOutsideRoot(root, pathsBase, target)) {
            out.push(
              packageDiag(
                RULES.configEscape,
                "tsconfig.json",
                `paths: ${alias}`,
                "",
                `the alias "${alias}" must not map outside the package`,
              ),
            );
          }
        }
      }
    }
  }

  for (const key of ["include", "files", "exclude"]) {
    const value = config[key];
    const entries = Array.isArray(value) ? value : value === undefined ? [] : [value];
    for (const entry of entries) {
      if (typeof entry === "string" && resolvesOutsideRoot(root, root, entry)) {
        out.push(packageDiag(RULES.configEscape, "tsconfig.json", `${key}: ${entry}`, "", `keep ${key} inside the package`));
      }
    }
  }

  return out;
}

function fileLinkTarget(range: string): string | null {
  if (range.startsWith("file:")) {
    return range.slice("file:".length);
  }
  if (range.startsWith("link:")) {
    return range.slice("link:".length);
  }
  return null;
}

/** Validate the pinned vendor/plugin-sdk dev artifact a plugin links for offline development. */
export function lintVendorSdk(root: string, pkg: PluginPackageInfo): Diagnostic[] {
  const out: Diagnostic[] = [];
  const sdkDev = pkg.devDependencies[SDK_PACKAGE];
  if (sdkDev === undefined) {
    return out;
  }
  const target = fileLinkTarget(sdkDev);
  if (target === null) {
    return out;
  }
  const vendorDir = resolve(root, target);
  if (existsSync(vendorDir) && !isInsideRoot(root, realpathSync(vendorDir))) {
    return [packageDiag(RULES.vendorSdk, "package.json", SDK_PACKAGE, SDK_PACKAGE, "stage the SDK inside the plugin root")];
  }
  const manifest = join(vendorDir, "package.json");
  if (!existsSync(manifest)) {
    out.push(
      packageDiag(RULES.vendorSdk, "package.json", SDK_PACKAGE, SDK_PACKAGE, `the vendored SDK is missing at ${target}`),
    );
    return out;
  }
  let sdk: Readonly<Record<string, unknown>>;
  try {
    sdk = JSON.parse(readFileSync(manifest, "utf8")) as Readonly<Record<string, unknown>>;
  } catch {
    out.push(
      packageDiag(RULES.vendorSdk, "package.json", SDK_PACKAGE, SDK_PACKAGE, `the vendored SDK package.json at ${target} is not valid JSON`),
    );
    return out;
  }
  if (sdk["name"] !== SDK_PACKAGE) {
    out.push(
      packageDiag(
        RULES.vendorSdk,
        "package.json",
        SDK_PACKAGE,
        String(sdk["name"] ?? ""),
        `the vendored SDK at ${target} declares name "${String(sdk["name"] ?? "")}", expected ${SDK_PACKAGE}`,
      ),
    );
  }
  const rootEntry = typeof sdk["exports"] === "object" && sdk["exports"] !== null && !Array.isArray(sdk["exports"])
    ? (sdk["exports"] as Readonly<Record<string, unknown>>)["."]
    : undefined;
  for (const { kind, file } of exportTargets(rootEntry)) {
    if (!existsSync(resolve(vendorDir, file)) || !isInsideRoot(vendorDir, realpathSync(resolve(vendorDir, file)))) {
      out.push(
        packageDiag(
          RULES.vendorSdk,
          "package.json",
          SDK_PACKAGE,
          SDK_PACKAGE,
          `the vendored SDK ${kind} target "${file}" is missing`,
        ),
      );
    }
  }
  return out;
}

/**
 * Lint one independent plugin checkout: its source imports, self-containment,
 * package export surface, compiler settings and vendored SDK artifact. Manifest
 * and version checks are separate (`lintManifest`).
 */
export function lintPlugin(root: string): Diagnostic[] {
  const pkg = readPluginPackage(root);
  return [...lintConfig(root), ...lintExports(root, pkg), ...lintVendorSdk(root, pkg), ...lintFindings(root, pkg, scan(root))];
}
