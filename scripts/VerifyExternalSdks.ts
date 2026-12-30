import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { builtinModules, isBuiltin } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import ts from "typescript-ast";
import { ExternalSdkEvidenceCapture, ancestorNodeModulePackages, sdkEvidencePath } from "./ExternalSdkEvidence";

const ROOT = resolve(import.meta.dir, "..");

export const EXTERNAL_SDK_KINDS = ["client-sdk", "plugin-sdk", "ui-sdk"] as const;
export type ExternalSdkKind = (typeof EXTERNAL_SDK_KINDS)[number];
export const EXTERNAL_SDK_NAMES: Readonly<Record<ExternalSdkKind, string>> = {
  "client-sdk": "@agent-harness/client-sdk",
  "plugin-sdk": "@agent-harness/plugin-sdk",
  "ui-sdk": "@agent-harness/ui-sdk",
};
export const EXTERNAL_SDK_OUT_DEFAULT = "dist";
export const SUPPLIED_COMBINED_RELEASE = "work/sdk-release-combined-20261228T1032Z";

const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`), "bun"]);
const LOCAL_RANGE = /^(?:workspace|file|link|portal):/;
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const FORBIDDEN_CLIENT_RUNTIME: readonly (readonly [string, RegExp])[] = [
  ["Bun runtime", /\bBun\s*\./],
  ["Node process global", /\bprocess\s*\.\s*(?:env|versions|platform|argv|exit|nextTick|cwd|stdout|stderr|on)\b/],
  ["CommonJS require", /\brequire\s*\(/],
  ["React", /\bReact\b/],
  ["React DOM", /\breact-dom\b/],
  ["JSX runtime", /\bjsx-runtime\b/],
  ["Cordis host runtime", /@deepseek-ai\/cordis/],
  ["engine source", /packages\/(?:host|core|api|kernel|storage|agent|sessions|harnesses)\//],
];
const FORBIDDEN_UI_BROWSER: readonly (readonly [string, RegExp])[] = [
  ["node builtin", /(?:^|[^A-Za-z0-9_$])node:/],
  ["Bun runtime", /\bBun\s*\./],
  ["Node process global", /\bprocess\s*\./],
  ["Tauri internals", /__TAURI_INTERNALS__/],
  ["React dispatcher", /ReactCurrentDispatcher/],
  ["React hook error", /Invalid hook call/],
];

export type ExternalCheck = { readonly id: string; readonly ok: boolean; readonly detail: string };
export type ShaCheck = {
  readonly kind: ExternalSdkKind;
  readonly path: string;
  readonly files: number;
  readonly verified: number;
  readonly missingOnDisk: readonly string[];
  readonly extraOnDisk: readonly string[];
  readonly mismatched: readonly string[];
  readonly manifestIntegrity: string;
  readonly computedIntegrity: string;
  readonly integrityOk: boolean;
};

type PackageManifest = {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly type?: unknown;
  readonly exports?: unknown;
  readonly dependencies?: unknown;
  readonly peerDependencies?: unknown;
  readonly [key: string]: unknown;
};

type ManifestSdk = {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly path?: unknown;
  readonly exports?: unknown;
  readonly dependencies?: unknown;
  readonly peerDependencies?: unknown;
  readonly compatibility?: { readonly host?: Record<string, unknown>; readonly peers?: unknown };
  readonly integrity?: unknown;
  readonly files?: Record<string, { readonly sha256?: unknown; readonly size?: unknown }>;
};

type CompatibilityManifest = {
  readonly schemaVersion?: unknown;
  readonly name?: unknown;
  readonly version?: unknown;
  readonly generatedBy?: unknown;
  readonly host?: { readonly name?: unknown; readonly version?: unknown; readonly protocol?: unknown; readonly uiContract?: unknown };
  readonly sdks?: Partial<Record<ExternalSdkKind, ManifestSdk>>;
};

export type ReleaseInspection = {
  readonly ok: boolean;
  readonly checks: readonly ExternalCheck[];
  readonly failures: readonly string[];
  readonly sha: readonly ShaCheck[];
  readonly manifest: CompatibilityManifest | null;
  readonly packages: Partial<Record<ExternalSdkKind, PackageManifest>>;
};

export type StagedSdk = {
  readonly kind: ExternalSdkKind;
  readonly dir: string;
  readonly sdkVersion: string;
  readonly releaseDependencies: Readonly<Record<string, string>>;
  readonly releasePeers: Readonly<Record<string, string>>;
  readonly thirdParty: Readonly<Record<string, { readonly version: string; readonly versions: readonly string[]; readonly ranges: readonly string[] }>>;
  readonly missingOptional: readonly string[];
};

export type ExternalVerifyOptions = {
  readonly root?: string;
  readonly out?: string;
  readonly log?: (line: string) => void;
  readonly keepStage?: boolean;
  readonly stageParent?: string;
  readonly examplesRoot?: string;
  readonly timeoutMs?: number;
  /** Fresh evidence output; requires clean, unchanged Harness source. */
  readonly evidence?: string;
};

export type ExternalSdkReport = {
  readonly out: string;
  readonly ok: boolean;
  readonly checks: ExternalCheck[];
  readonly failures: string[];
  readonly sha: readonly ShaCheck[];
  readonly manifestVersion: string;
  readonly stageRoot: string;
  readonly stageRetained: boolean;
  readonly staged: Partial<Record<ExternalSdkKind, StagedSdk>>;
  readonly examples: { readonly client: string; readonly uiPlugin: string; readonly plugin: string };
  readonly summary: { readonly checks: number; readonly passed: number; readonly failed: number };
};

type CheckSink = {
  readonly evidence?: ExternalSdkEvidenceCapture;
  readonly checks: ExternalCheck[];
  readonly failures: string[];
  readonly push: (id: string, ok: boolean, detail: string) => void;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function posix(path: string): string {
  return path.replaceAll("\\", "/");
}

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWithin(file: string, directory: string): boolean {
  const rel = relative(resolve(directory), resolve(file));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith("../") && !isAbsolute(rel));
}

function displayPath(root: string, path: string): string {
  return posix(relative(resolve(root), resolve(path))) || ".";
}

function readJsonFile(file: string, label: string): { readonly ok: true; readonly value: Record<string, unknown> } | { readonly ok: false; readonly problem: string } {
  if (!existsSync(file)) return { ok: false, problem: `${label} is missing: ${file}` };
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isRecord(parsed)) return { ok: false, problem: `${label} must be a JSON object` };
    return { ok: true, value: parsed };
  } catch (error) {
    return { ok: false, problem: `${label} is not valid JSON: ${errorMessage(error)}` };
  }
}

function stringMap(value: unknown, field: string, problems: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  if (value === undefined) return map;
  if (!isRecord(value)) {
    problems.push(`${field} must be an object`);
    return map;
  }
  for (const [name, range] of Object.entries(value)) {
    if (typeof range !== "string" || range.trim() === "") {
      problems.push(`${field}.${name} must be a non-empty version range`);
      continue;
    }
    map[name] = range;
  }
  return map;
}

function isLocalRange(range: string): boolean {
  return LOCAL_RANGE.test(range) || range.startsWith(".") || range.startsWith("/") || isAbsolute(range) || /^[A-Za-z]:[\\/]/.test(range);
}

function stableJson(value: unknown): string {
  return JSON.stringify(value);
}

function parseVersion(version: string): readonly [number, number, number] | null {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version.trim());
  if (match === null) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

function compareVersion(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  for (let index = 0; index < 3; index++) {
    if (a[index]! !== b[index]!) return a[index]! - b[index]!;
  }
  return 0;
}

function bump(range: readonly [number, number, number], part: "major" | "minor" | "patch"): readonly [number, number, number] {
  if (part === "major") return [range[0] + 1, 0, 0];
  if (part === "minor") return [range[0], range[1] + 1, 0];
  return [range[0], range[1], range[2] + 1];
}

/** Small offline semver range check for the published dependency ranges used by the SDK manifests. */
export function versionSatisfies(version: string, range: string): boolean {
  const actual = parseVersion(version);
  if (actual === null) return false;
  const normalized = range.replace(/(>=|<=|>|<|=)\s+/g, "$1");
  for (const alternative of normalized.split("||")) {
    const tokens = alternative.trim().split(/\s+/).filter((token) => token !== "");
    if (tokens.length === 0 || tokens.includes("*") || tokens.includes("x") || tokens.includes("X")) return true;
    let satisfied = true;
    for (const rawToken of tokens) {
      const token = rawToken.trim();
      if (token === "*" || token === "x" || token === "X") continue;
      if (token.startsWith("^")) {
        const lower = parseVersion(token.slice(1));
        if (lower === null) return false;
        const upper = lower[0] > 0 ? bump(lower, "major") : lower[1] > 0 ? bump(lower, "minor") : bump(lower, "patch");
        if (compareVersion(actual, lower) < 0 || compareVersion(actual, upper) >= 0) satisfied = false;
      } else if (token.startsWith("~")) {
        const lower = parseVersion(token.slice(1));
        if (lower === null) return false;
        const upper = bump(lower, "minor");
        if (compareVersion(actual, lower) < 0 || compareVersion(actual, upper) >= 0) satisfied = false;
      } else if (token.startsWith(">=")) {
        const lower = parseVersion(token.slice(2));
        if (lower === null || compareVersion(actual, lower) < 0) satisfied = false;
      } else if (token.startsWith("<=")) {
        const upper = parseVersion(token.slice(2));
        if (upper === null || compareVersion(actual, upper) > 0) satisfied = false;
      } else if (token.startsWith(">")) {
        const lower = parseVersion(token.slice(1));
        if (lower === null || compareVersion(actual, lower) <= 0) satisfied = false;
      } else if (token.startsWith("<")) {
        const upper = parseVersion(token.slice(1));
        if (upper === null || compareVersion(actual, upper) >= 0) satisfied = false;
      } else {
        const parts = token.split(".").filter((part) => part !== "");
        const exact = parseVersion(token);
        if (exact === null || /[A-Za-z*]/.test(token.replace(/^v/, ""))) return false;
        if (parts.length >= 3) {
          if (compareVersion(actual, exact) !== 0) satisfied = false;
        } else if (parts.length === 2) {
          const upper = bump(exact, "minor");
          if (compareVersion(actual, exact) < 0 || compareVersion(actual, upper) >= 0) satisfied = false;
        } else {
          const upper = bump(exact, "major");
          if (compareVersion(actual, exact) < 0 || compareVersion(actual, upper) >= 0) satisfied = false;
        }
      }
    }
    if (satisfied) return true;
  }
  return false;
}

type Target = { readonly key: string; readonly condition: string; readonly target: string };

function collectExportTargets(key: string, value: unknown, condition: string, targets: Target[], problems: string[]): void {
  if (typeof value === "string") {
    targets.push({ key, condition, target: value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectExportTargets(key, item, `${condition}[${index}]`, targets, problems));
    return;
  }
  if (isRecord(value)) {
    for (const [name, nested] of Object.entries(value)) {
      if (name === "repo") {
        problems.push(`exports["${key}"] exposes the source-only "repo" condition`);
        continue;
      }
      collectExportTargets(key, nested, condition === "" ? name : `${condition}.${name}`, targets, problems);
    }
    return;
  }
  problems.push(`exports["${key}"] has an unsupported target under ${condition || "."}`);
}

function firstStringTarget(value: unknown, conditions: readonly string[]): string | undefined {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return undefined;
  for (const condition of conditions) {
    const target = value[condition];
    if (typeof target === "string") return target;
  }
  return undefined;
}

function walkFiles(dir: string): { readonly files: string[]; readonly symlinks: string[]; readonly problems: string[] } {
  const files: string[] = [];
  const symlinks: string[] = [];
  const problems: string[] = [];
  const walk = (current: string): void => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = join(current, entry.name);
      const rel = posix(relative(dir, full));
      let stat;
      try {
        stat = lstatSync(full);
      } catch (error) {
        problems.push(`cannot inspect ${rel}: ${errorMessage(error)}`);
        continue;
      }
      if (stat.isSymbolicLink()) {
        symlinks.push(rel);
        continue;
      }
      if (stat.isDirectory()) {
        walk(full);
      } else if (stat.isFile()) {
        files.push(rel);
      } else {
        problems.push(`not a regular file or directory: ${rel}`);
      }
    }
  };
  walk(dir);
  return { files: files.sort(), symlinks, problems };
}

function integrityOf(files: Readonly<Record<string, { readonly sha256: string; readonly size: number }>>): string {
  const listing = Object.keys(files)
    .sort()
    .map((path) => `${files[path]!.sha256}  ${path}\n`)
    .join("");
  return `sha256:${sha256(listing)}`;
}

function moduleSpecifiers(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      found.push(node.argument.literal.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] !== undefined && ts.isStringLiteral(node.arguments[0])) {
      found.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...new Set(found)];
}

function relativeSpecifierExists(filePath: string, specifier: string): boolean {
  const target = resolve(dirname(filePath), specifier);
  if (existsSync(target) && statSync(target).isFile()) return true;
  if (/\.js$/.test(target)) {
    const stem = target.replace(/\.js$/, "");
    for (const candidate of [`${stem}.d.ts`, `${stem}.ts`, `${stem}.tsx`]) {
      if (existsSync(candidate) && statSync(candidate).isFile()) return true;
    }
  }
  for (const candidate of [`${target}.d.ts`, `${target}.ts`, `${target}/index.d.ts`, `${target}/index.js`]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return true;
  }
  return false;
}

function declaredAllows(specifier: string, declared: Readonly<Record<string, string>>): boolean {
  return Object.keys(declared).some((name) => specifier === name || specifier.startsWith(`${name}/`));
}

function isNodeBuiltin(specifier: string): boolean {
  return NODE_BUILTINS.has(specifier);
}

function isBrowserSafeFile(kind: ExternalSdkKind, rel: string): boolean {
  if (kind === "client-sdk") return true;
  if (kind === "ui-sdk") return /^lib\/(?:index|Factory|Components)\.(?:js|d\.ts)$/.test(rel);
  return false;
}

function scanReleaseContent(
  kind: ExternalSdkKind,
  packageDir: string,
  files: readonly string[],
  declared: Readonly<Record<string, string>>,
  root: string,
): string[] {
  const problems: string[] = [];
  const rootSlash = posix(root);
  for (const rel of files) {
    const full = join(packageDir, rel);
    if (!/\.(?:js|d\.ts|ts|json|md)$/.test(rel)) continue;
    const text = readFileSync(full, "utf8");
    if (text.includes(root) || text.includes(rootSlash)) problems.push(`${rel} embeds the repository root path`);
    if (rel.endsWith("package.json")) continue;
    const isDeclaration = rel.endsWith(".d.ts");
    if (!rel.endsWith(".js") && !isDeclaration) continue;

    const browserSafe = isBrowserSafeFile(kind, rel);
    for (const specifier of moduleSpecifiers(full, text)) {
      if (specifier.startsWith(".")) {
        if (!relativeSpecifierExists(full, specifier)) problems.push(`${rel}: broken relative import ${specifier}`);
        continue;
      }
      if (kind === "ui-sdk" && browserSafe && rel.endsWith(".js")) {
        problems.push(`${rel}: browser-safe UI runtime entry imports ${specifier}`);
        continue;
      }
      if (declaredAllows(specifier, declared)) {
        if (browserSafe && (isNodeBuiltin(specifier) || kind === "client-sdk" && /^@deepseek-ai\//.test(specifier))) {
          problems.push(`${rel}: browser-safe entry imports ${specifier}`);
        }
        continue;
      }
      if (isNodeBuiltin(specifier)) {
        if (browserSafe) problems.push(`${rel}: browser-safe entry imports Node builtin ${specifier}`);
        else if (isDeclaration) problems.push(`${rel}: declaration imports Node builtin ${specifier}`);
        continue;
      }
      if (kind === "ui-sdk" && specifier === "react" && browserSafe) continue;
      if (kind === "ui-sdk" && !browserSafe && specifier.startsWith("react") && !isDeclaration) continue;
      if (isDeclaration && (specifier === "react" || specifier.startsWith("react/")) && Object.hasOwn(declared, "@types/react")) continue;
      problems.push(`${rel}: undeclared module specifier ${specifier}`);
    }

    if (rel.endsWith(".js") && kind === "client-sdk") {
      for (const [label, pattern] of FORBIDDEN_CLIENT_RUNTIME) {
        if (pattern.test(text)) problems.push(`${rel}: forbidden ${label}`);
      }
    }
    if (rel.endsWith(".js") && kind === "ui-sdk" && browserSafe) {
      for (const [label, pattern] of FORBIDDEN_UI_BROWSER) {
        if (pattern.test(text)) problems.push(`${rel}: forbidden ${label}`);
      }
    }
  }
  return [...new Set(problems)];
}

/** Verify a supplied release output folder (manifest, package exports, files and SHA-256 integrity). */
export function inspectReleaseOutput(outDir: string): ReleaseInspection {
  const checks: ExternalCheck[] = [];
  const failures: string[] = [];
  const sha: ShaCheck[] = [];
  const packages: Partial<Record<ExternalSdkKind, PackageManifest>> = {};
  const check = (id: string, ok: boolean, detail: string): void => {
    checks.push({ id, ok, detail });
    if (!ok) failures.push(`${id}: ${detail}`);
  };

  const out = resolve(outDir);
  check("manifest:folder", existsSync(out) && statSync(out).isDirectory(), `${out}`);
  const manifestFile = join(out, "manifests", "compatibility.json");
  const manifestRead = readJsonFile(manifestFile, "compatibility manifest");
  check("manifest:exists", manifestRead.ok, manifestRead.ok ? posix(relative(out, manifestFile)) : manifestRead.problem);
  if (!manifestRead.ok) {
    return { ok: false, checks, failures, sha, manifest: null, packages };
  }
  const manifestText = readFileSync(manifestFile, "utf8");
  const manifest = manifestRead.value as CompatibilityManifest;
  const manifestRootLooksAbsolute = /[A-Za-z]:[\\/]/.test(manifestText);
  check("manifest:schema", manifest.schemaVersion === 1 && typeof manifest.version === "string" && SEMVER.test(manifest.version) && isRecord(manifest.host) && typeof manifest.host.name === "string" && typeof manifest.host.version === "string", `schemaVersion ${String(manifest.schemaVersion)}, version ${String(manifest.version)}, host ${String(isRecord(manifest.host) ? manifest.host.name : undefined)}@${String(isRecord(manifest.host) ? manifest.host.version : undefined)}`);
  check("manifest:portable-path", !manifestRootLooksAbsolute && !manifestText.includes(posix(ROOT)), "no absolute repository path or drive letter in compatibility.json");
  check("manifest:sdks", isRecord(manifest.sdks) && EXTERNAL_SDK_KINDS.every((kind) => isRecord(manifest.sdks?.[kind])), `entries ${Object.keys(isRecord(manifest.sdks) ? manifest.sdks : {}).join(", ")}`);

  for (const kind of EXTERNAL_SDK_KINDS) {
    const sdk = manifest.sdks?.[kind];
    const expectedName = EXTERNAL_SDK_NAMES[kind];
    const expectedPath = `sdks/${kind}`;
    if (!isRecord(sdk)) {
      check(`sdk:${kind}`, false, `missing manifest entry for ${kind}`);
      continue;
    }
    const packageDir = resolve(out, expectedPath);
    check(
      `manifest:${kind}`,
      sdk.name === expectedName && sdk.path === expectedPath && typeof sdk.version === "string" && SEMVER.test(sdk.version) && sdk.version === manifest.version,
      `${String(sdk.name)}@${String(sdk.version)} at ${String(sdk.path)}`,
    );
    if (!existsSync(packageDir) || !statSync(packageDir).isDirectory()) {
      check(`package:${kind}`, false, `release folder ${expectedPath} is missing`);
      continue;
    }
    const packageRead = readJsonFile(join(packageDir, "package.json"), `${kind} package.json`);
    if (!packageRead.ok) {
      check(`package:${kind}`, false, packageRead.problem);
      continue;
    }
    const pkg = packageRead.value as PackageManifest;
    packages[kind] = pkg;

    const dependencyProblems: string[] = [];
    const dependencies = stringMap(pkg.dependencies, "dependencies", dependencyProblems);
    const peerDependencies = stringMap(pkg.peerDependencies, "peerDependencies", dependencyProblems);
    for (const [field, map] of [["dependencies", dependencies], ["peerDependencies", peerDependencies]] as const) {
      for (const [name, range] of Object.entries(map)) {
        if (isLocalRange(range)) dependencyProblems.push(`${field}.${name} uses local or workspace range ${range}`);
        if (name === expectedName || name.startsWith("@agent-harness/")) dependencyProblems.push(`${field}.${name} is not a third-party dependency`);
      }
    }
    check(
      `package:${kind}`,
      pkg.name === sdk.name && pkg.name === expectedName && pkg.version === sdk.version && pkg.version === manifest.version && pkg.type === "module" && dependencyProblems.length === 0,
      dependencyProblems.length === 0 ? `${String(pkg.name)}@${String(pkg.version)} type module, deps ${JSON.stringify(dependencies)}, peers ${JSON.stringify(peerDependencies)}` : dependencyProblems.join("; "),
    );
    check(
      `compat:${kind}`,
      stableJson(sdk.dependencies ?? {}) === stableJson(dependencies) &&
        stableJson(sdk.peerDependencies ?? {}) === stableJson(peerDependencies) &&
        isRecord(sdk.compatibility) &&
        isRecord(sdk.compatibility.host) &&
        sdk.compatibility.host.name === manifest.host?.name &&
        sdk.compatibility.host.version === manifest.host?.version &&
        stableJson(sdk.compatibility.peers ?? {}) === stableJson(peerDependencies),
      `manifest dependencies/peers mirror package.json; compatibility host ${String(sdk.compatibility?.host?.name)}@${String(sdk.compatibility?.host?.version)}`,
    );

    const exportProblems: string[] = [];
    if (!isRecord(pkg.exports)) {
      exportProblems.push("package.json exports must be an object of explicit entries");
    } else {
      if (!Object.hasOwn(pkg.exports, ".")) exportProblems.push('exports has no "." entry');
      if (stableJson(pkg.exports) !== stableJson(sdk.exports)) exportProblems.push("manifest exports do not mirror package.json exports");
      const targets: Target[] = [];
      for (const [key, value] of Object.entries(pkg.exports)) collectExportTargets(key, value, "", targets, exportProblems);
      for (const { key, condition, target } of targets) {
        const label = `exports["${key}"]${condition === "" ? "" : ` (${condition})`}`;
        if (!target.startsWith("./")) {
          exportProblems.push(`${label} target ${target} must start with "./"`);
          continue;
        }
        if (target.includes("\\") || target.includes("*")) {
          exportProblems.push(`${label} target ${target} must be an explicit portable path`);
          continue;
        }
        if (/(?:^|\/)src\//.test(target)) {
          exportProblems.push(`${label} target ${target} points into source`);
          continue;
        }
        if (/\.tsx?$/.test(target) && !/\.d\.[cm]?ts$/.test(target)) {
          exportProblems.push(`${label} target ${target} is TypeScript source`);
          continue;
        }
        const targetPath = resolve(packageDir, target);
        if (!isWithin(targetPath, packageDir)) {
          exportProblems.push(`${label} target ${target} escapes the release folder`);
          continue;
        }
        if (!existsSync(targetPath)) {
          exportProblems.push(`${label} target ${target} is missing`);
          continue;
        }
        const targetStat = statSync(targetPath);
        if (!targetStat.isFile()) exportProblems.push(`${label} target ${target} is not a file`);
        else if (targetStat.size === 0) exportProblems.push(`${label} target ${target} is empty`);
      }
      const rootRuntime = firstStringTarget(pkg.exports["."], ["default", "import", "bun", "node", "require"]);
      const rootTypes = (isRecord(pkg.exports["."]) && typeof pkg.exports["."].types === "string" ? pkg.exports["."].types : undefined) ?? (typeof pkg.types === "string" ? pkg.types : undefined);
      if (rootRuntime === undefined || !/\.(?:js|mjs|cjs)$/.test(rootRuntime)) exportProblems.push('exports["."] has no JavaScript runtime target');
      if (rootTypes === undefined || !/\.d\.[cm]?ts$/.test(rootTypes)) exportProblems.push('exports["."] has no declaration target');
    }
    for (const key of Object.keys(dependencies).concat(Object.keys(peerDependencies))) {
      // already validated; keep the loop shape explicit for readers of the report
    }
    check(`exports:${kind}`, exportProblems.length === 0, exportProblems.length === 0 ? `${Object.keys(isRecord(pkg.exports) ? pkg.exports : {}).length} explicit entries, all targets present` : exportProblems.join("; "));

    const walked = walkFiles(packageDir);
    const diskFiles = walked.files;
    const manifestFiles = isRecord(sdk.files) ? sdk.files : {};
    const listed = Object.keys(manifestFiles).sort();
    const missingOnDisk = listed.filter((file) => !diskFiles.includes(file));
    const extraOnDisk = diskFiles.filter((file) => !Object.hasOwn(manifestFiles, file));
    const fileProblems = [...walked.problems, ...walked.symlinks.map((file) => `release artifact is a symbolic link: ${file}`)];
    if (!isRecord(sdk.files) || listed.length === 0) fileProblems.push("manifest files map is missing or empty");
    check(`files:${kind}`, fileProblems.length === 0 && missingOnDisk.length === 0 && extraOnDisk.length === 0, fileProblems.length > 0 ? fileProblems.join("; ") : `disk ${diskFiles.length} files, manifest ${listed.length} files${missingOnDisk.length > 0 ? `, missing on disk: ${missingOnDisk.join(", ")}` : ""}${extraOnDisk.length > 0 ? `, extra on disk: ${extraOnDisk.join(", ")}` : ""}`);

    const mismatched: string[] = [];
    let verified = 0;
    for (const file of listed) {
      const entry = manifestFiles[file];
      if (!entry || typeof entry.sha256 !== "string" || typeof entry.size !== "number") {
        mismatched.push(`${file} (invalid manifest entry)`);
        continue;
      }
      const full = join(packageDir, file);
      if (!existsSync(full) || !statSync(full).isFile()) {
        mismatched.push(`${file} (missing)`);
        continue;
      }
      const bytes = readFileSync(full);
      const hash = sha256(bytes);
      if (entry.sha256 !== hash || entry.size !== bytes.length) {
        mismatched.push(`${file} (sha256/size mismatch)`);
        continue;
      }
      verified += 1;
    }
    const computedIntegrity = isRecord(sdk.files) ? integrityOf(Object.fromEntries(Object.entries(manifestFiles).map(([file, entry]) => [file, { sha256: typeof entry.sha256 === "string" ? entry.sha256 : "", size: typeof entry.size === "number" ? entry.size : -1 }]))) : "";
    const integrityOk = typeof sdk.integrity === "string" && /^sha256:[0-9a-f]{64}$/.test(sdk.integrity) && sdk.integrity === computedIntegrity;
    const shaRecord: ShaCheck = {
      kind,
      path: expectedPath,
      files: listed.length,
      verified,
      missingOnDisk,
      extraOnDisk,
      mismatched,
      manifestIntegrity: typeof sdk.integrity === "string" ? sdk.integrity : "",
      computedIntegrity,
      integrityOk,
    };
    sha.push(shaRecord);
    check(`sha:${kind}:files`, missingOnDisk.length === 0 && extraOnDisk.length === 0 && mismatched.length === 0 && listed.length > 0, `${verified}/${listed.length} files match manifest sha256/size${mismatched.length > 0 ? `; mismatches: ${mismatched.join(", ")}` : ""}${missingOnDisk.length > 0 ? `; missing on disk: ${missingOnDisk.join(", ")}` : ""}${extraOnDisk.length > 0 ? `; not in manifest: ${extraOnDisk.join(", ")}` : ""}`);
    check(`sha:${kind}:integrity`, integrityOk, `${shaRecord.manifestIntegrity}${integrityOk ? " matches recomputed listing" : ` != recomputed ${computedIntegrity}`}`);
    const contentProblems = scanReleaseContent(kind, packageDir, diskFiles, { ...dependencies, ...peerDependencies }, ROOT);
    check(`content:${kind}`, contentProblems.length === 0, contentProblems.length === 0 ? `imports and browser-safe constraints hold for ${diskFiles.filter((file) => /\.(?:js|d\.ts)$/.test(file)).length} runtime/declaration files` : contentProblems.slice(0, 12).join("; ") + (contentProblems.length > 12 ? `; +${contentProblems.length - 12} more` : ""));
  }

  return { ok: failures.length === 0, checks, failures, sha, manifest, packages };
}

function installedPackageCandidates(root: string, name: string): string[] {
  const candidates: string[] = [];
  const direct = join(root, "node_modules", ...name.split("/"));
  if (existsSync(join(direct, "package.json"))) candidates.push(realpathSync(direct));
  const store = join(root, "node_modules", ".bun");
  if (existsSync(store)) {
    const prefix = `${name.replaceAll("/", "+")}@`;
    for (const entry of readdirSync(store).sort()) {
      if (!entry.startsWith(prefix)) continue;
      const candidate = join(store, entry, "node_modules", ...name.split("/"));
      if (existsSync(join(candidate, "package.json"))) {
        const real = realpathSync(candidate);
        if (!candidates.includes(real)) candidates.push(real);
      }
    }
  }
  return candidates;
}

function readInstalledManifest(dir: string): { readonly name: string; readonly version: string; readonly raw: Record<string, unknown> } | null {
  const read = readJsonFile(join(dir, "package.json"), "installed package.json");
  if (!read.ok) return null;
  const name = read.value["name"];
  const version = read.value["version"];
  if (typeof name !== "string" || typeof version !== "string") return null;
  return { name, version, raw: read.value };
}

function findInstalledPackage(root: string, name: string, range?: string): { readonly dir: string; readonly version: string; readonly raw: Record<string, unknown> } | null {
  for (const dir of installedPackageCandidates(root, name)) {
    const manifest = readInstalledManifest(dir);
    if (manifest === null) continue;
    if (range === undefined || versionSatisfies(manifest.version, range)) {
      return { dir, version: manifest.version, raw: manifest.raw };
    }
  }
  return null;
}

type ClosureEdge = {
  readonly name: string;
  readonly range: string;
  readonly optional: boolean;
  readonly targetKey: string | null;
};

type ClosurePackage = {
  readonly key: string;
  readonly name: string;
  readonly version: string;
  readonly dir: string;
  readonly raw: Record<string, unknown>;
  readonly edges: readonly ClosureEdge[];
  readonly ranges: readonly string[];
};

type ThirdPartyClosure = {
  readonly ok: boolean;
  readonly packages: Readonly<Record<string, ClosurePackage>>;
  readonly topLevel: Readonly<Record<string, string>>;
  readonly missingOptional: readonly string[];
  readonly problems: readonly string[];
};

type FoundPackage = { readonly dir: string; readonly version: string; readonly raw: Record<string, unknown> };

/** Resolve a dependency from an installed package's own Bun isolated node_modules layout, then fall back globally. */
function resolveDependencyFrom(parentDir: string, name: string, range: string): FoundPackage | null {
  let dir = resolve(parentDir);
  for (;;) {
    const candidate = join(dir, "node_modules", ...name.split("/"));
    if (existsSync(join(candidate, "package.json"))) {
      try {
        const real = realpathSync(candidate);
        const manifest = readInstalledManifest(real);
        if (manifest !== null && versionSatisfies(manifest.version, range)) {
          return { dir: real, version: manifest.version, raw: manifest.raw };
        }
      } catch {
        // A stale or broken candidate symlink is ignored; another ancestor or the global fallback can still match.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function thirdPartyClosure(root: string, declared: Readonly<Record<string, string>>, kind: ExternalSdkKind): ThirdPartyClosure {
  const packages = new Map<string, { key: string; name: string; version: string; dir: string; raw: Record<string, unknown>; edges: ClosureEdge[]; ranges: Set<string> }>();
  const missingOptional: string[] = [];
  const problems: string[] = [];
  const pending: string[] = [];
  const processed = new Set<string>();

  const addPackage = (found: FoundPackage, name: string, range: string): string => {
    const key = `${name}@${found.version}`;
    const existing = packages.get(key);
    if (existing !== undefined) {
      existing.ranges.add(range);
      return key;
    }
    const pkg = { key, name, version: found.version, dir: found.dir, raw: found.raw, edges: [] as ClosureEdge[], ranges: new Set<string>([range]) };
    packages.set(key, pkg);
    pending.push(key);
    return key;
  };

  for (const [name, range] of Object.entries(declared)) {
    if (name === EXTERNAL_SDK_NAMES[kind] || name.startsWith("@agent-harness/")) {
      problems.push(`${kind}: declared dependency ${name} is not third-party`);
      continue;
    }
    if (isLocalRange(range)) {
      problems.push(`${kind}: declared dependency ${name} uses local range ${range}`);
      continue;
    }
    const found = findInstalledPackage(root, name, range);
    if (found === null) {
      problems.push(`missing installed declared third-party package ${name}@${range} for ${kind}`);
      continue;
    }
    addPackage(found, name, range);
  }

  while (pending.length > 0) {
    const key = pending.shift()!;
    if (processed.has(key)) continue;
    processed.add(key);
    const pkg = packages.get(key)!;
    const deps = isRecord(pkg.raw["dependencies"]) ? pkg.raw["dependencies"] : {};
    const optionalDeps = isRecord(pkg.raw["optionalDependencies"]) ? pkg.raw["optionalDependencies"] : {};
    const peers = isRecord(pkg.raw["peerDependencies"]) ? pkg.raw["peerDependencies"] : {};
    const peerMeta = isRecord(pkg.raw["peerDependenciesMeta"]) ? pkg.raw["peerDependenciesMeta"] : {};
    const edges: { name: string; range: string; optional: boolean }[] = [];
    for (const [name, range] of Object.entries(deps)) {
      if (typeof range === "string") edges.push({ name, range, optional: false });
    }
    for (const [name, range] of Object.entries(optionalDeps)) {
      if (typeof range === "string") edges.push({ name, range, optional: true });
    }
    for (const [name, range] of Object.entries(peers)) {
      if (typeof range !== "string") continue;
      const meta = isRecord(peerMeta[name]) ? peerMeta[name] : undefined;
      edges.push({ name, range, optional: meta?.["optional"] === true });
    }
    for (const edge of edges) {
      const found = resolveDependencyFrom(pkg.dir, edge.name, edge.range) ?? findInstalledPackage(root, edge.name, edge.range);
      if (found === null) {
        if (edge.optional) missingOptional.push(`${edge.name}@${edge.range} (optional for ${key})`);
        else problems.push(`missing installed third-party package ${edge.name}@${edge.range} required by ${key}`);
        pkg.edges.push({ ...edge, targetKey: null });
        continue;
      }
      const targetKey = addPackage(found, edge.name, edge.range);
      pkg.edges.push({ ...edge, targetKey });
    }
  }

  const topLevel: Record<string, string> = {};
  const sortedPackages: Record<string, ClosurePackage> = {};
  for (const key of [...packages.keys()].sort()) {
    const pkg = packages.get(key)!;
    sortedPackages[key] = { key: pkg.key, name: pkg.name, version: pkg.version, dir: pkg.dir, raw: pkg.raw, edges: pkg.edges, ranges: [...pkg.ranges].sort() };
    if (!Object.hasOwn(topLevel, pkg.name)) topLevel[pkg.name] = key;
  }
  const orderedTopLevel = Object.fromEntries(Object.entries(topLevel).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { ok: problems.length === 0, packages: sortedPackages, topLevel: orderedTopLevel, missingOptional, problems };
}

function copyThirdPartyTree(closure: ThirdPartyClosure, fixtureDir: string): { readonly problems: readonly string[]; readonly copies: number } {
  const problems: string[] = [];
  const placements = new Map<string, ClosurePackage>();
  const packageDirOf = (name: string): string => join(fixtureDir, "node_modules", ...name.split("/"));
  for (const [name, key] of Object.entries(closure.topLevel)) {
    const pkg = closure.packages[key]!;
    const dest = packageDirOf(name);
    copyDirectory(pkg.dir, dest);
    placements.set(dest, pkg);
  }
  const findResolved = (parentPath: string, name: string): ClosurePackage | null => {
    let dir = parentPath;
    while (isWithin(dir, fixtureDir)) {
      const candidate = join(dir, "node_modules", ...name.split("/"));
      const placed = placements.get(candidate);
      if (placed !== undefined) return placed;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return null;
  };
  const materialized = new Set<string>();
  const materialize = (packagePath: string, pkg: ClosurePackage): void => {
    const visitKey = `${packagePath}::${pkg.key}`;
    if (materialized.has(visitKey)) return;
    materialized.add(visitKey);
    for (const edge of pkg.edges) {
      if (edge.targetKey === null) continue;
      const target = closure.packages[edge.targetKey]!;
      const existing = findResolved(packagePath, edge.name);
      if (existing !== null && existing.key === target.key) continue;
      const dest = join(packagePath, "node_modules", ...edge.name.split("/"));
      const already = placements.get(dest);
      if (already !== undefined) {
        if (already.key !== target.key) problems.push(`conflicting nested placement for ${edge.name} at ${displayPath(fixtureDir, dest)}`);
        continue;
      }
      copyDirectory(target.dir, dest);
      placements.set(dest, target);
      materialize(dest, target);
    }
  };
  for (const [dest, pkg] of [...placements.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    materialize(dest, pkg);
  }
  for (const [dest, pkg] of placements) {
    if (!isWithin(dest, join(fixtureDir, "node_modules"))) problems.push(`placement escapes fixture node_modules: ${dest}`);
    if (pkg.name.startsWith("@agent-harness/")) problems.push(`third-party placement copied workspace package ${pkg.name}`);
  }
  return { problems, copies: placements.size };
}

function copyDirectory(source: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination, { recursive: true, dereference: true, force: true });
}

function copyExampleTree(source: string, destination: string): string[] {
  const copied: string[] = [];
  const walk = (from: string, to: string): void => {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (["node_modules", "dist", ".git"].includes(entry.name)) continue;
      const sourcePath = join(from, entry.name);
      const targetPath = join(to, entry.name);
      if (entry.isDirectory()) {
        walk(sourcePath, targetPath);
      } else if (entry.isFile()) {
        mkdirSync(dirname(targetPath), { recursive: true });
        cpSync(sourcePath, targetPath, { force: true });
        copied.push(posix(relative(destination, targetPath)));
      }
    }
  };
  walk(source, destination);
  return copied.sort();
}

function offlineEnv(fixture: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of ["NODE_PATH", "AGENT_HARNESS_UI_SDK_DIR", "BUN_CONFIG_REGISTRY", "BUN_INSTALL_CACHE_DIR", "XDG_CACHE_HOME", "HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP"]) {
    delete env[name];
  }
  const home = join(fixture, "home");
  const temp = join(fixture, "tmp");
  const cache = join(fixture, "bun-cache");
  mkdirSync(home, { recursive: true });
  mkdirSync(temp, { recursive: true });
  mkdirSync(cache, { recursive: true });
  env["AGENT_HARNESS_BUN"] = process.execPath;
  env["BUN_CONFIG_REGISTRY"] = "http://127.0.0.1:9";
  env["BUN_INSTALL_CACHE_DIR"] = cache;
  env["XDG_CACHE_HOME"] = home;
  env["HOME"] = home;
  env["USERPROFILE"] = home;
  env["TMPDIR"] = temp;
  env["TEMP"] = temp;
  env["TMP"] = temp;
  return env;
}

type RunResult = { readonly ok: boolean; readonly status: number | null; readonly stdout: string; readonly stderr: string; readonly timedOut: boolean };

function runBun(fixture: string, args: readonly string[], timeoutMs: number, evidence?: ExternalSdkEvidenceCapture, id = "", maxBuffer = 32 * 1024 * 1024): RunResult {
  const inputs = evidence?.inputs(fixture, args) ?? [];
  const startedAt = Date.now();
  const done = spawnSync(process.execPath, args, {
    cwd: fixture,
    env: offlineEnv(fixture),
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer,
  });
  const errorCode = (done.error as NodeJS.ErrnoException | undefined)?.code;
  const timedOut = errorCode === "ETIMEDOUT" || (done.error instanceof Error && /timed?\s*out/i.test(done.error.message));
  const result = {
    ok: done.status === 0 && !timedOut,
    status: done.status,
    stdout: done.stdout ?? "",
    stderr: done.stderr ?? "",
    timedOut,
  };
  evidence?.command(fixture, id, args, inputs, result, startedAt, Date.now());
  return result;
}

function outputSummary(result: RunResult): string {
  if (result.timedOut) return `STALE: command timed out; stdout=${JSON.stringify(result.stdout.slice(-300))} stderr=${JSON.stringify(result.stderr.slice(-300))}`;
  const output = `${result.stdout}${result.stderr}`.trim();
  return output.length <= 1200 ? output : `${output.slice(0, 600)}\n...\n${output.slice(-600)}`;
}

function writeText(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const CLIENT_CONSUMER_TYPES = `
import {
  AgentError, AttentionTier, WS_PATH, createAiClient, createClient, createLocalClient,
  type AgentClient, type ChatRequest, type ChatResult, type ClientOptions, type FetchLike,
  type MethodParams, type MethodResult,
} from "@agent-harness/client-sdk";
import { createFakeLocal, fail } from "@agent-harness/client-sdk/testing";

const options: ClientOptions = { baseUrl: "http://example.test", token: "t" };
const remote: AgentClient = createClient(options);
const local: AgentClient = createLocalClient(async () => ({ ok: true, data: { items: [], next_cursor: null } }));
const ai = createAiClient({ baseUrl: "http://example.test", token: "t" });
const fake = createFakeLocal({ "projects.list": { items: [], next_cursor: null } });
const error = new AgentError({ code: "x", message: "m" });
const path: string = WS_PATH;
const tier: AttentionTier = AttentionTier.NeedsInput;
const chat: ChatRequest = { model: "m", messages: [] };
const result: ChatResult = {} as ChatResult;
const params: MethodParams<"projects.list"> = {};
const methodResult: MethodResult<"projects.list"> = { items: [], nextCursor: null };
const fetchLike: FetchLike = async () => new Response("{}");
async function probe(): Promise<void> {
  await remote.projects.list();
  await local.projects.list();
  await fake.client.sessions.list({});
  console.log(ai, error, path, tier, chat, result, params, methodResult, fetchLike, fail);
}
void probe;
`;

const CLIENT_BROWSER_ENTRY = `
import { AgentError, HARNESS_PREFIX, createClient, createLocalClient } from "@agent-harness/client-sdk";
import { createFakeLocal, fail } from "@agent-harness/client-sdk/testing";
const fake = createFakeLocal({ "projects.list": { items: [], next_cursor: null } });
const local = createLocalClient(fake.dispatch);
export { AgentError, HARNESS_PREFIX, createClient, createLocalClient, createFakeLocal, fail };
export async function browserProbe() {
  const listed = await local.projects.list();
  return { prefix: HARNESS_PREFIX, items: listed.items.length, failureCode: fail("x").code, hasClient: typeof createClient === "function" };
}
`;

const CLIENT_BROWSER_PROBE = `
import { pathToFileURL } from "node:url";
const built = await import(pathToFileURL(process.argv[2]!).href) as {
  browserProbe(): Promise<{ prefix: string; items: number; failureCode: string; hasClient: boolean }>;
  AgentError: unknown;
};
const report = await built.browserProbe();
console.log(JSON.stringify({ ...report, agentError: typeof built.AgentError }));
`;

const PLUGIN_CONSUMER_TYPES = `
import {
  SystemClock, ManualClock, AiRole, PluginCapability, definePlugin, registerHook, Service, Context,
  parseSecretRef, isSecretRef, AiProviderSchema, FileExtractionError, ISSUE_WRITE, yamlText,
  type IClock, type IPlugin, type AiProvider, type IStorageService, type IFileExtractor, type IExtraction,
} from "@agent-harness/plugin-sdk";

const clock: IClock = new SystemClock();
const manual: IClock = new ManualClock(new Date(0), "UTC");
const role: AiRole = AiRole.USER;
const roleValue: string = role.value;
const capability: string = PluginCapability.ContributeTools;
const secret = parseSecretRef("secret:env:TOKEN");
const secretFlag: boolean = isSecretRef("secret:env:TOKEN");
const schema: unknown = AiProviderSchema;
const error: FileExtractionError = new FileExtractionError("unsupported", "unsupported");
const issue: string = ISSUE_WRITE;
const yaml: string = yamlText({ a: 1 });
const define: typeof definePlugin = definePlugin;
const hook: typeof registerHook = registerHook;
const service: typeof Service = Service;
const context: typeof Context = Context;
const plugin: IPlugin<Record<string, never>> = {} as IPlugin<Record<string, never>>;
const provider: AiProvider = {} as AiProvider;
const storage: IStorageService | null = null;
const extractor: IFileExtractor | null = null;
const extraction: IExtraction | null = null;
export const used = [clock, manual, roleValue, capability, secret, secretFlag, schema, error, issue, yaml, define, hook, service, context, plugin, provider, storage, extractor, extraction] as const;
`;

const PLUGIN_RUNTIME_PROBE = `
import {
  SystemClock, ManualClock, AiRole, PluginCapability, definePlugin, registerHook, Service, Context,
  parseSecretRef, isSecretRef, AiProviderSchema, FileExtractionError, ISSUE_WRITE, yamlText,
} from "@agent-harness/plugin-sdk";
const clock = new SystemClock();
const now = clock.now();
const manual = new ManualClock(new Date(0), "UTC");
manual.advance(5);
const role = AiRole.of("user");
const parsed = parseSecretRef("secret:env:TOKEN");
const error = new FileExtractionError("unsupported", "no");
console.log(JSON.stringify({
  nowIsDate: now instanceof Date,
  manualMs: manual.now().getTime(),
  timeZone: manual.timeZone,
  roleUser: role === AiRole.USER && role.value === "user",
  capability: PluginCapability.ContributeTools,
  secretScheme: parsed?.scheme ?? null,
  secretPath: parsed?.path ?? null,
  secretFlag: isSecretRef("secret:env:TOKEN"),
  errorCode: error.code,
  errorMessage: error.message,
  issueWrite: ISSUE_WRITE,
  yaml: yamlText({ a: 1 }),
  factories: [typeof definePlugin, typeof registerHook, typeof Service, typeof Context],
  schemaPresent: Boolean(AiProviderSchema),
}));
`;

const UI_CONSUMER_TYPES = `
import { Card, defineUiModule as defineRoot, type PluginStore, type ScopedClient, type UiChatApi, type UiChatItem, type UiComposerApi, type UiComposerAttachment, type UiComponent, type UiHostObject, type UiModuleFactory, type UiModuleProps, type UiPaneApi, type UiPluginApi } from "@agent-harness/ui-sdk";
import { defineUiModule } from "@agent-harness/ui-sdk/Factory";
import { UI_SDK_COMPONENTS } from "@agent-harness/ui-sdk/Components";
import { buildUiModule, type BuildUiModuleOptions, type BuildUiModuleResult } from "@agent-harness/ui-sdk/Build";
import { UI_BUN_ENV, buildAndTypecheckUiModule, resolveUiBunExecutable } from "@agent-harness/ui-sdk/BuildCli";
import { uiSdkDeclarations, uiSdkTypeSources, type UiSdkTypeSources } from "@agent-harness/ui-sdk/Declarations";
import { UI_MODULE_PROBLEM_PREFIX, UI_MODULE_SOURCE_ENTRIES, UI_SDK_DECLARATION_FILE, UI_SDK_DIR_ENV, uiComposerTemplateDir, uiModuleBuildCli, uiModuleTemplateDir, uiSdkIndexSource, uiSdkRoot } from "@agent-harness/ui-sdk/Template";
import { membersOfSdkType, sdkExportNames, sdkHint } from "@agent-harness/ui-sdk/Members";

const composer: UiComposerApi = { sessionId: null, projectId: null, send: async () => {}, draft: "", setDraft() {}, busy: false, stop() {}, model: { id: null, label: null }, attachments: [], addAttachments: async () => {}, removeAttachment() {} };
const chat: UiChatApi = { items: [] as readonly UiChatItem[], openSession() {}, back() {} };
const pane: UiPaneApi = { id: "p", state: { get: () => null, set() {} }, setUrl() {}, setTitle() {}, close() {} };
const store: PluginStore = { get: () => null, set() {}, remove() {} };
const client: ScopedClient = { ns: () => null };
const attachment: UiComposerAttachment = { name: "a", size: 1 };
const host: UiHostObject = { contract: 5, react: {}, jsxRuntime: {}, ui: {} };
const api: UiPluginApi = { composer, chat, pane, contract: 5, client, navigate(_to: string) {}, toast(_message: string) {}, theme: { mode: "light" }, store };
const factory: UiModuleFactory = defineUiModule((_api: UiPluginApi) => null);
const rootFactory: UiModuleFactory = defineRoot((_api: UiPluginApi) => null);
const component: UiComponent = Card;
export function Demo(props: UiModuleProps) { return <Card className="x">{props.api.contract}</Card>; }
const options: BuildUiModuleOptions = { entry: "src/index.tsx", outDir: "." };
const built: Promise<BuildUiModuleResult> = buildUiModule(options);
const builtCli: Promise<string[]> = buildAndTypecheckUiModule(".", { bun: "bun" });
const declarations: string = uiSdkDeclarations();
const sources: UiSdkTypeSources = uiSdkTypeSources();
const names: readonly string[] = [...UI_SDK_COMPONENTS, ...sdkExportNames(), ...(membersOfSdkType("UiPluginApi") ?? [])];
const hint: string | null = sdkHint("x");
const constants: readonly [string, string, string, readonly string[], string, string] = [UI_BUN_ENV, resolveUiBunExecutable(), UI_SDK_DIR_ENV, UI_MODULE_SOURCE_ENTRIES, UI_MODULE_PROBLEM_PREFIX, UI_SDK_DECLARATION_FILE];
const paths: readonly string[] = [uiSdkRoot(), uiModuleTemplateDir(), uiComposerTemplateDir(), uiSdkIndexSource(), uiModuleBuildCli()];
export const used = [api, attachment, host, factory, rootFactory, component, built, builtCli, declarations, sources, names, hint, constants, paths] as const;
`;

const UI_BROWSER_ENTRY = `
import { Badge, Button, Card, defineUiModule } from "@agent-harness/ui-sdk";
import { defineUiModule as defineFactory } from "@agent-harness/ui-sdk/Factory";
import { UI_SDK_COMPONENTS } from "@agent-harness/ui-sdk/Components";
export const parts = { Badge, Button, Card, defineUiModule, defineFactory, UI_SDK_COMPONENTS };
`;

const UI_BROWSER_PROBE = `
import { pathToFileURL } from "node:url";
const hostButton = () => "host-button";
const hostCard = () => "host-card";
const hostBadge = () => "host-badge";
(globalThis as Record<string, unknown>).__AGENT_HARNESS_UI__ = {
  contract: 5,
  react: {},
  jsxRuntime: {},
  ui: { Button: hostButton, Card: hostCard, Badge: hostBadge },
};
const built = await import(pathToFileURL(process.argv[2]!).href) as {
  parts: { Button: unknown; Card: unknown; Badge: unknown; defineUiModule: unknown; defineFactory: unknown; UI_SDK_COMPONENTS: readonly string[] };
};
console.log(JSON.stringify({
  buttonIdentity: built.parts.Button === hostButton,
  cardIdentity: built.parts.Card === hostCard,
  badgeIdentity: built.parts.Badge === hostBadge,
  rootPassthrough: (built.parts.defineUiModule as (value: unknown) => unknown)(hostButton) === hostButton,
  factoryPassthrough: (built.parts.defineFactory as (value: unknown) => unknown)(hostBadge) === hostBadge,
  components: built.parts.UI_SDK_COMPONENTS.length,
  rootManufacturer: typeof built.parts.defineUiModule,
  factoryManufacturer: typeof built.parts.defineFactory,
}));
`;

const UI_EXAMPLE_HOST_PROBE = `
import { pathToFileURL } from "node:url";
const modulePath = process.argv[2]!;
let hookCalls = 0;
let setterCalls = 0;
const uiMap: Record<string, unknown> = {};
const ui = new Proxy(uiMap, {
  get(target, key) {
    if (typeof key === "string" && !(key in target)) target[key] = (props: unknown) => ({ host: key, props });
    return target[key];
  },
});
(globalThis as Record<string, unknown>).__AGENT_HARNESS_UI__ = {
  contract: 5,
  react: {
    useState: (initial: unknown) => {
      hookCalls += 1;
      return [initial, () => { setterCalls += 1; }];
    },
  },
  jsxRuntime: {
    Fragment: Symbol.for("fragment"),
    jsx: (type: unknown, props: unknown) => ({ type, props }),
    jsxs: (type: unknown, props: unknown) => ({ type, props }),
  },
  ui,
};
const toasts: string[] = [];
const api = {
  contract: 5,
  client: {},
  navigate() {},
  toast(message: string) { toasts.push(message); },
  theme: { mode: "light" },
  store: { get: () => null, set() {}, remove() {} },
};
const mod = await import(pathToFileURL(modulePath).href) as { default: (value: unknown) => unknown };
const component = mod.default(api);
const tree = typeof component === "function" ? (component as () => unknown)() : component;
function find(node: unknown, type: unknown): { props?: Record<string, unknown> } | undefined {
  if (node === null || typeof node !== "object") return undefined;
  if ((node as { type?: unknown }).type === type) return node as { props?: Record<string, unknown> };
  const props = (node as { props?: Record<string, unknown> }).props ?? {};
  const children = props.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = find(child, type);
      if (found !== undefined) return found;
    }
  } else {
    return find(children, type);
  }
  return undefined;
}
const used = ["Card", "CardHeader", "CardTitle", "CardDescription", "CardContent", "Button", "Badge"];
const present = Object.fromEntries(used.map((name) => [name, find(tree, uiMap[name]) !== undefined]));
const button = find(tree, uiMap.Button);
const onClick = button?.props?.onClick;
if (typeof onClick === "function") (onClick as () => void)();
const badge = find(tree, uiMap.Badge);
console.log(JSON.stringify({ hookCalls, setterCalls, present, badgeChild: badge?.props?.children, toasts }));
`;

export function resolutionProbeSource(publicSpecs: readonly string[], forbiddenSpecs: readonly string[]): string {
  return `const publicSpecs = ${JSON.stringify(publicSpecs)};\nconst forbiddenSpecs = ${JSON.stringify(forbiddenSpecs)};\nconst targets = {};\nfor (const specifier of publicSpecs) {\n  try { targets[specifier] = Bun.resolveSync(specifier, import.meta.dir); } catch (error) { targets[specifier] = "ERROR: " + (error instanceof Error ? error.message : String(error)); }\n}\nconst forbidden = {};\nfor (const specifier of forbiddenSpecs) {\n  try { forbidden[specifier] = Bun.resolveSync(specifier, import.meta.dir); } catch { forbidden[specifier] = null; }\n}\nconsole.log(JSON.stringify({ targets, forbidden }));\n`;
}

function writeTsConfig(file: string, include: readonly string[], options: Record<string, unknown> = {}): void {
  writeText(file, `${JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "Bundler",
      lib: ["ESNext", "DOM", "DOM.Iterable"],
      types: [],
      strict: true,
      noUncheckedIndexedAccess: true,
      skipLibCheck: true,
      noEmit: true,
      verbatimModuleSyntax: true,
      paths: {},
      ...options,
    },
    include,
  }, null, 2)}\n`);
}

function tscBinIn(root: string): string {
  const bin = join(root, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(bin)) throw new Error(`repository typescript compiler is missing at ${bin}`);
  return bin;
}

/** Evidence-only regular-file toolchain; reuse the offline dependency materializer. */
export function materializeEvidenceCompiler(root: string, fixture: string, kind: ExternalSdkKind): string {
  const installed = findInstalledPackage(root, "typescript");
  if (!installed) throw new Error("Installed TypeScript compiler is missing");
  const tools = sdkEvidencePath(join(fixture, ".evidence-toolchain"), true);
  if (existsSync(tools)) throw new Error("Evidence toolchain directory must be fresh");
  const closure = thirdPartyClosure(root, { typescript: installed.version }, kind);
  if (!closure.ok) throw new Error("Evidence compiler dependency closure: " + closure.problems.join("; "));
  const copied = copyThirdPartyTree(closure, tools);
  if (copied.problems.length) throw new Error("Evidence compiler materialization: " + copied.problems.join("; "));
  return sdkEvidencePath(join(tools, "node_modules", "typescript", "bin", "tsc"));
}

function packageNamesInNodeModules(nodeModules: string): string[] {
  const names: string[] = [];
  if (!existsSync(nodeModules)) return names;
  for (const entry of readdirSync(nodeModules, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    if (entry.name.startsWith("@")) {
      const scope = join(nodeModules, entry.name);
      if (!entry.isDirectory()) continue;
      for (const child of readdirSync(scope, { withFileTypes: true })) {
        if (existsSync(join(scope, child.name, "package.json"))) names.push(`${entry.name}/${child.name}`);
      }
    } else if (existsSync(join(nodeModules, entry.name, "package.json"))) {
      names.push(entry.name);
    }
  }
  return names.sort();
}

function symlinksIn(dir: string): string[] {
  const found: string[] = [];
  if (!existsSync(dir)) return found;
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) found.push(posix(relative(dir, full)));
      else if (stat.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return found.sort();
}

/**
 * Put export-less shadow packages at the stage's node_modules. A fixture that
 * lacks a package name available in an ancestor node_modules then fails to
 * resolve instead of silently falling back to the repository workspace.
 */
function writeFallbackBarrier(stageRoot: string, names: readonly string[]): void {
  for (const name of names) {
    writeText(join(stageRoot, "node_modules", ...name.split("/"), "package.json"), `${JSON.stringify({
      name,
      version: "0.0.0",
      type: "module",
      exports: {},
    }, null, 2)}\n`);
  }
}

type FixtureProject = {
  readonly kind: ExternalSdkKind;
  readonly dir: string;
  readonly sdkDir: string;
  readonly sdkVersion: string;
  readonly releaseDependencies: Readonly<Record<string, string>>;
  readonly releasePeers: Readonly<Record<string, string>>;
  readonly blockedResolution: readonly string[];
};

function stageOneSdk(
  root: string,
  releaseOut: string,
  kind: ExternalSdkKind,
  packageManifest: PackageManifest,
  stageRoot: string,
  barrierNames: readonly string[],
  timeoutMs: number,
  rb: CheckSink,
): { readonly project: FixtureProject | null; readonly staged: StagedSdk | null } {
  void timeoutMs;
  const version = typeof packageManifest.version === "string" ? packageManifest.version : "";
  const depsProblems: string[] = [];
  const dependencies = stringMap(packageManifest.dependencies, "dependencies", depsProblems);
  const peers = stringMap(packageManifest.peerDependencies, "peerDependencies", depsProblems);
  const declared = { ...dependencies, ...peers };
  const fixtureDir = join(stageRoot, kind);
  mkdirSync(fixtureDir, { recursive: true });
  // Stop Bun and TypeScript from inheriting the repository tsconfig path mappings
  // when the fixture lives in the worktree's ignored work/ folder.
  writeText(join(fixtureDir, "tsconfig.json"), `${JSON.stringify({ compilerOptions: { paths: {} } }, null, 2)}\n`);
  const insideStage = isWithin(fixtureDir, stageRoot) && resolve(fixtureDir) !== resolve(stageRoot);
  const releasePkg = readJsonFile(join(releaseOut, "sdks", kind, "package.json"), "release package.json");
  const releaseHasWorkspaces = releasePkg.ok && Object.hasOwn(releasePkg.value, "workspaces");
  rb.push(`stage:${kind}:fixture`, insideStage, `${displayPath(root, fixtureDir)} is a fixture under the ignored work stage`);
  if (!insideStage) return { project: null, staged: null };
  rb.push(`stage:${kind}:tsconfig`, true, "fixture tsconfig.json has empty paths so Bun and tsc cannot inherit repository path mappings");

  const releasePackageDir = join(releaseOut, "sdks", kind);
  const sdkDir = join(fixtureDir, "node_modules", "@agent-harness", kind);
  copyDirectory(releasePackageDir, sdkDir);
  const releaseManifest = readJsonFile(join(releaseOut, "manifests", "compatibility.json"), "manifest");
  const manifestSdk = releaseManifest.ok ? (releaseManifest.value["sdks"] as Record<string, { files?: Record<string, { sha256?: string; size?: number }> }> | undefined)?.[kind] : undefined;
  const copyProblems: string[] = [];
  if (manifestSdk?.files !== undefined) {
    for (const [file, entry] of Object.entries(manifestSdk.files)) {
      const copied = join(sdkDir, file);
      if (!existsSync(copied)) {
        copyProblems.push(`${file} missing from staged copy`);
        continue;
      }
      const bytes = readFileSync(copied);
      if (entry.sha256 !== sha256(bytes) || entry.size !== bytes.length) copyProblems.push(`${file} hash differs in staged copy`);
    }
  } else {
    copyProblems.push("manifest has no file table for staged copy verification");
  }
  rb.push(`stage:${kind}:sdk-copy`, copyProblems.length === 0, copyProblems.length === 0 ? `copied ${Object.keys(manifestSdk?.files ?? {}).length} SDK files with matching sha256/size -> node_modules/@agent-harness/${kind}` : copyProblems.join("; "));

  const closure = thirdPartyClosure(root, declared, kind);
  const uniqueVersions = new Set(Object.keys(closure.packages)).size;
  rb.push(
    `stage:${kind}:third-party-resolution`,
    closure.ok,
    closure.problems.length === 0
      ? `resolved declared third-party closure: ${Object.keys(closure.topLevel).length} names / ${uniqueVersions} versions${closure.missingOptional.length > 0 ? `, ${closure.missingOptional.length} missing optional packages skipped` : ""}`
      : closure.problems.join("; "),
  );
  const copiedTree = closure.ok ? copyThirdPartyTree(closure, fixtureDir) : { problems: ["closure resolution failed"], copies: 0 };
  rb.push(`stage:${kind}:third-party-copy`, copiedTree.problems.length === 0, copiedTree.problems.length === 0 ? `staged ${copiedTree.copies} local package copies with nested copies for conflicting versions; no symlinks` : copiedTree.problems.join("; "));

  const installed = packageNamesInNodeModules(join(fixtureDir, "node_modules"));
  const expected = [`@agent-harness/${kind}`, ...Object.keys(closure.topLevel)].sort();
  const missing = expected.filter((name) => !installed.includes(name));
  const extra = installed.filter((name) => !expected.includes(name));
  const links = symlinksIn(join(fixtureDir, "node_modules"));
  rb.push(`stage:${kind}:node-modules`, missing.length === 0 && extra.length === 0 && links.length === 0, missing.length + extra.length + links.length === 0 ? `exact declared packages at node_modules top level (${installed.length}): @agent-harness/${kind} + ${Object.keys(closure.topLevel).length} third-party; no symlinks` : `missing ${missing.join(", ") || "none"}; unexpected ${extra.join(", ") || "none"}; symlinks ${links.join(", ") || "none"}`);

  const directProblems: string[] = [];
  for (const [name, range] of Object.entries(declared)) {
    const key = closure.topLevel[name];
    const stagedPackage = key === undefined ? undefined : closure.packages[key];
    if (stagedPackage === undefined) directProblems.push(`${name}@${range} is not staged`);
    else if (!versionSatisfies(stagedPackage.version, range)) directProblems.push(`${name}@${stagedPackage.version} does not satisfy ${range}`);
  }
  rb.push(`stage:${kind}:declared-versions`, directProblems.length === 0, directProblems.length === 0 ? Object.entries(declared).map(([name, range]) => `${name}@${closure.packages[closure.topLevel[name] ?? ""]?.version} (${range})`).join(", ") : directProblems.join("; "));

  writeText(join(fixtureDir, "package.json"), `${JSON.stringify({
    name: `external-${kind}-fixture`,
    private: true,
    type: "module",
    dependencies: {
      [`@agent-harness/${kind}`]: version,
      ...dependencies,
    },
    ...(Object.keys(peers).length === 0 ? {} : { peerDependencies: peers }),
  }, null, 2)}\n`);
  rb.push(`stage:${kind}:manifest-clean`, !releaseHasWorkspaces, `fixture package.json is private, has no workspaces field, and declares only ${EXTERNAL_SDK_NAMES[kind]}${Object.keys(declared).length > 0 ? ` with third-party ${Object.keys(declared).join(", ")}` : ""}`);

  const thirdParty: Record<string, { readonly version: string; readonly versions: readonly string[]; readonly ranges: readonly string[] }> = {};
  for (const [name, key] of Object.entries(closure.topLevel)) {
    const top = closure.packages[key]!;
    const versions = [...new Set(Object.values(closure.packages).filter((pkg) => pkg.name === name).map((pkg) => pkg.version))].sort();
    thirdParty[name] = { version: top.version, versions, ranges: top.ranges };
  }
  const staged: StagedSdk = {
    kind,
    dir: fixtureDir,
    sdkVersion: version,
    releaseDependencies: dependencies,
    releasePeers: peers,
    thirdParty,
    missingOptional: closure.missingOptional,
  };
  const blockedResolution = barrierNames.filter((name) => !installed.includes(name)).sort();
  return { project: { kind, dir: fixtureDir, sdkDir, sdkVersion: version, releaseDependencies: dependencies, releasePeers: peers, blockedResolution }, staged: closure.ok && copyProblems.length === 0 ? staged : null };
}

function publicSpecifiers(kind: ExternalSdkKind, packageManifest: PackageManifest): string[] {
  const exportsField = isRecord(packageManifest.exports) ? packageManifest.exports : { ".": undefined };
  return Object.keys(exportsField).sort().map((key) => EXTERNAL_SDK_NAMES[kind] + (key === "." ? "" : key.slice(1)));
}

// Bun resolves these compatibility modules to loader identifiers, not files.
// Keep the set bounded: an unknown non-path result is still an isolation failure.
const BUN_RESOLUTION_ALIASES = new Set(["abort-controller", "node-fetch", "undici", "ws"]);

export function isRuntimeBuiltinResolution(specifier: string, target: string, isBun = typeof process.versions.bun === "string"): boolean {
  const canonical = (value: string): string => value.startsWith("node:") ? value.slice(5) : value;
  if (BUN_RESOLUTION_ALIASES.has(canonical(specifier)) || BUN_RESOLUTION_ALIASES.has(canonical(target)) || specifier === "bun" || target === "bun") {
    return isBun && specifier === target && (specifier === "bun" || BUN_RESOLUTION_ALIASES.has(specifier));
  }
  return isBuiltin(specifier) && isBuiltin(target) && canonical(specifier) === canonical(target);
}

export function forbiddenResolutionProblems(specifiers: readonly string[], resolutions: unknown, isBun = typeof process.versions.bun === "string"): string[] {
  if (!isRecord(resolutions)) return ["missing or malformed forbidden resolution report"];
  const problems: string[] = [];
  for (const specifier of specifiers) {
    if (!Object.hasOwn(resolutions, specifier)) {
      problems.push(specifier + " -> missing resolution result");
      continue;
    }
    const target = resolutions[specifier];
    if (target === null || typeof target === "string" && isRuntimeBuiltinResolution(specifier, target, isBun)) continue;
    problems.push(specifier + " -> " + String(target));
  }
  return problems;
}

export function publicResolutionProblems(specifiers: readonly string[], resolutions: unknown, sdkDir: string, fixtureDir: string): string[] {
  if (!isRecord(resolutions)) return ["missing or malformed public resolution report"];
  const problems: string[] = [];
  try {
    const sdk = realpathSync(sdkDir);
    const fixture = realpathSync(fixtureDir);
    if (!isWithin(sdk, fixture)) return ["SDK directory resolves outside fixture: " + sdk];
    for (const specifier of specifiers) {
      const target = Object.hasOwn(resolutions, specifier) ? resolutions[specifier] : undefined;
      if (typeof target !== "string" || !isAbsolute(target) || !isWithin(target, sdk) || !existsSync(target)) {
        problems.push(specifier + " -> " + String(target));
        continue;
      }
      const actual = realpathSync(target);
      if (!isWithin(actual, sdk) || !isWithin(actual, fixture) || !statSync(actual).isFile()) {
        problems.push(specifier + " resolves outside SDK fixture or is not a file: " + target + " -> " + actual);
      }
    }
  } catch (error) {
    problems.push("public resolution filesystem check failed: " + errorMessage(error));
  }
  return problems;
}

export function resolutionSpecifiers(ownKind: ExternalSdkKind, packageManifest: Pick<PackageManifest, "exports">, blockedResolution: readonly string[]) {
  const specs = publicSpecifiers(ownKind, packageManifest);
  const forbidden = [...new Set([
    ...blockedResolution,
    ...EXTERNAL_SDK_KINDS.filter((kind) => kind !== ownKind).map((kind) => EXTERNAL_SDK_NAMES[kind]),
    "@agent-harness/core",
    "@agent-harness/protocol",
    "@agent-harness/host",
    "@agent-harness/kernel",
  ])].sort();
  return { publicSpecs: specs, forbiddenSpecs: forbidden };
}

function verifyResolution(project: FixtureProject, packageManifest: PackageManifest, timeoutMs: number, rb: CheckSink): void {
  const { publicSpecs: specs, forbiddenSpecs: forbidden } = resolutionSpecifiers(project.kind, packageManifest, project.blockedResolution);
  const probeFile = join(project.dir, "resolve-probe.mjs");
  writeText(probeFile, resolutionProbeSource(specs, forbidden));
  const result = runBun(project.dir, ["resolve-probe.mjs"], timeoutMs, rb.evidence, "resolve");
  if (!result.ok || result.stderr.trim() !== "") {
    rb.push(`resolve:${project.kind}:probe`, false, `resolution probe failed: ${outputSummary(result)}`);
    return;
  }
  let report: unknown;
  try {
    report = JSON.parse(result.stdout.trim());
  } catch (error) {
    rb.push(`resolve:${project.kind}:probe`, false, `resolution probe returned non-JSON: ${errorMessage(error)}`);
    return;
  }
  if (!isRecord(report)) {
    rb.push(`resolve:${project.kind}:probe`, false, "resolution probe returned a malformed report");
    return;
  }
  const resolvedProblems = publicResolutionProblems(specs, report.targets, project.sdkDir, project.dir);
  rb.push(`resolve:${project.kind}:public`, resolvedProblems.length === 0, resolvedProblems.length === 0 ? `${specs.join(", ")} resolve only inside fixture node_modules/@agent-harness/${project.kind}` : resolvedProblems.join("; "));
  if (resolvedProblems.length === 0 && isRecord(report.targets)) rb.evidence?.resolution(project.kind, report.targets);
  const leaked = forbiddenResolutionProblems(forbidden, report.forbidden);
  rb.push(`resolve:${project.kind}:no-workspace`, leaked.length === 0, leaked.length === 0 ? `undeclared workspace/root packages unresolved or runtime builtin identifiers through the fallback barrier (${forbidden.length} checked)` : `unexpected resolution: ${leaked.join("; ")}`);
}

function verifyTypecheck(
  project: FixtureProject,
  tscBin: string,
  configName: string,
  timeoutMs: number,
  rb: CheckSink,
  id: string,
  label: string,
): boolean {
  const result = runBun(project.dir, [tscBin, "--noEmit", ...(rb.evidence ? ["--listFiles"] : []), "--pretty", "false", "-p", configName], timeoutMs, rb.evidence, id);
  const output = `${result.stdout}${result.stderr}`.trim();
  const ok = result.ok && (rb.evidence ? result.stderr.trim() === "" : output === "");
  rb.push(id, ok, ok ? `${label}: tsc --noEmit -p ${configName} clean` : outputSummary(result));
  if (ok && rb.evidence) {
    rb.evidence.types(project.kind, id, result.stdout);
    rb.push(id + ":inputs", true, "captured compiler files from the successful semantic typecheck");
  }
  return ok;
}

function verifyClientSdk(
  root: string,
  project: FixtureProject,
  packageManifest: PackageManifest,
  examplesRoot: string,
  timeoutMs: number,
  rb: CheckSink,
): string {
  const tscBin = rb.evidence ? materializeEvidenceCompiler(root, project.dir, project.kind) : tscBinIn(root);
  verifyResolution(project, packageManifest, timeoutMs, rb);

  // Copy the read-only example into the clean fixture (never modified in place).
  const exampleDir = join(examplesRoot, "client");
  const exampleState = existsSync(join(exampleDir, "main.ts")) ? "verified" : "missing";
  if (exampleState === "missing") {
    rb.push("example:client:present", false, `examples/client/main.ts not found in ${exampleDir}`);
  } else {
    copyExampleTree(exampleDir, project.dir);
    const sourceImports = readFileSync(join(project.dir, "main.ts"), "utf8");
    const sourceProblems: string[] = [];
    for (const specifier of moduleSpecifiers(join(project.dir, "main.ts"), sourceImports)) {
      if (specifier.startsWith(".")) continue;
      if (specifier === EXTERNAL_SDK_NAMES["client-sdk"] || specifier.startsWith(`${EXTERNAL_SDK_NAMES["client-sdk"]}/`)) continue;
      sourceProblems.push(`main.ts imports ${specifier}`);
    }
    rb.push("example:client:public-imports", sourceProblems.length === 0, sourceProblems.length === 0 ? "examples/client/main.ts imports only @agent-harness/client-sdk and its public ./testing entry" : sourceProblems.join("; "));
    writeText(join(project.dir, "consumer.ts"), CLIENT_CONSUMER_TYPES);
    writeTsConfig(join(project.dir, "tsconfig.consumer-bundler.json"), ["consumer.ts"]);
    writeTsConfig(join(project.dir, "tsconfig.consumer-nodenext.json"), ["consumer.ts"], { module: "NodeNext", moduleResolution: "NodeNext", moduleDetection: "force" });
    const bundler = verifyTypecheck(project, tscBin, "tsconfig.consumer-bundler.json", timeoutMs, rb, "types:client-sdk:bundler", "public declarations (. and ./testing)");
    const nodenext = verifyTypecheck(project, tscBin, "tsconfig.consumer-nodenext.json", timeoutMs, rb, "types:client-sdk:nodenext", "public declarations (. and ./testing)");
    const exampleTsconfig = existsSync(join(project.dir, "tsconfig.json"));
    if (exampleTsconfig) {
      verifyTypecheck(project, tscBin, "tsconfig.json", timeoutMs, rb, "example:client:types", "examples/client tsconfig.json");
    } else {
      rb.push("example:client:types", false, "examples/client/tsconfig.json is missing");
    }
    const ran = runBun(project.dir, ["main.ts"], timeoutMs, rb.evidence, "example:client:run");
    let runtimeOk = ran.ok && ran.stderr.trim() === "";
    const detailParts: string[] = [];
    try {
      const lines = ran.stdout.trim().split(/\r?\n/).filter((line) => line !== "");
      const report = JSON.parse(lines[lines.length - 1] ?? "{}") as Record<string, unknown>;
      runtimeOk = runtimeOk && lines[0] === "scripted failure: project_not_found (No project p-missing)" && report["localProjects"] === 0 && report["remoteProjects"] === 0 && report["failureCode"] === "project_not_found" && Array.isArray(report["fakeCalls"]) && report["fakeCalls"].length === 2;
    } catch {
      runtimeOk = false;
    }
    rb.push("example:client:run", runtimeOk, runtimeOk ? "examples/client/main.ts ran offline with local, remote and typed-error output" : outputSummary(ran));
    void detailParts;
    void bundler;
    void nodenext;
  }

  // Browser-safe target bundle of the public entries, built from local fixture copies.
  writeText(join(project.dir, "browser-entry.ts"), CLIENT_BROWSER_ENTRY);
  let bundlePath = "";
  try {
    const built = awaitBunBuild(project.dir, ["browser-entry.ts"], join(project.dir, "browser-out"), "browser", rb.evidence);
    bundlePath = built.path;
    rb.push("browser:client-sdk:bundle", built.ok, built.ok ? "Bun.build target browser bundled . and ./testing with zod from the fixture only" : built.problem);
  } catch (error) {
    rb.push("browser:client-sdk:bundle", false, errorMessage(error));
  }
  if (bundlePath !== "") {
    const code = readFileSync(bundlePath, "utf8");
    const browserProblems: string[] = [];
    for (const specifier of moduleSpecifiers(bundlePath, code)) {
      if (!specifier.startsWith(".")) browserProblems.push(`bundle keeps external import ${specifier}`);
    }
    for (const [label, pattern] of FORBIDDEN_CLIENT_RUNTIME) {
      if (pattern.test(code)) browserProblems.push(`bundle contains ${label}`);
    }
    rb.push("browser:client-sdk:safe", browserProblems.length === 0, browserProblems.length === 0 ? `browser bundle ${Buffer.byteLength(code)} bytes has no Node/Bun/React/server imports` : [...new Set(browserProblems)].join("; "));
    writeText(join(project.dir, "browser-probe.ts"), CLIENT_BROWSER_PROBE);
    const ran = runBun(project.dir, ["browser-probe.ts", bundlePath], timeoutMs, rb.evidence, "browser:client-sdk:run");
    let ok = ran.ok && ran.stderr.trim() === "";
    try {
      const report = JSON.parse(ran.stdout.trim()) as Record<string, unknown>;
      ok = ok && report["items"] === 0 && report["failureCode"] === "x" && report["hasClient"] === true && report["agentError"] === "function" && typeof report["prefix"] === "string";
    } catch {
      ok = false;
    }
    rb.push("browser:client-sdk:run", ok, ok ? "browser target bundle ran local fake and typed error without Node/Bun globals" : outputSummary(ran));
  }
  return exampleState;
}

function awaitBunBuild(fixture: string, entrypoints: readonly string[], outdir: string, target: "browser" | "bun", evidence?: ExternalSdkEvidenceCapture): { readonly ok: boolean; readonly path: string; readonly problem: string } {
  const metadataPath = join(outdir, "sdk-inputs.json");
  const source = `const out = await Bun.build({ ${evidence ? "metafile: true," : ""} entrypoints: ${JSON.stringify(entrypoints.map((entry) => join(fixture, entry)))}, outdir: ${JSON.stringify(outdir)}, target: ${JSON.stringify(target)}, format: "esm", sourcemap: "none", splitting: false, minify: false }); if (!out.success) { console.error(out.logs.map((log) => log.message).join("; ")); process.exit(1); } if (out.outputs.length !== 1) { console.error("expected one output"); process.exit(1); } ${evidence ? `await Bun.write(${JSON.stringify(metadataPath)}, JSON.stringify(out.metafile));` : ""} console.log(out.outputs[0].path);`;
  const done = runBun(fixture, ["-e", source], 60_000, evidence, "bundle", evidence ? 32 * 1024 * 1024 : 1024 * 1024);
  const stdout = done.stdout ?? "";
  const stderr = done.stderr ?? "";
  if (done.status !== 0) return { ok: false, path: "", problem: `Bun.build failed: ${(stderr || stdout).trim()}` };
  const path = stdout.trim().split(String.fromCharCode(10)).map(line => line.trim()).filter(Boolean).pop() ?? "";
  evidence?.bundle(fixture, metadataPath, path);
  return { ok: true, path, problem: "" };
}

function verifyPluginSdk(
  root: string,
  project: FixtureProject,
  packageManifest: PackageManifest,
  examplesRoot: string,
  timeoutMs: number,
  rb: CheckSink,
): string {
  const tscBin = rb.evidence ? materializeEvidenceCompiler(root, project.dir, project.kind) : tscBinIn(root);
  verifyResolution(project, packageManifest, timeoutMs, rb);

  writeText(join(project.dir, "consumer.ts"), PLUGIN_CONSUMER_TYPES);
  writeTsConfig(join(project.dir, "tsconfig.consumer.json"), ["consumer.ts"]);
  verifyTypecheck(project, tscBin, "tsconfig.consumer.json", timeoutMs, rb, "types:plugin-sdk", "public authoring declarations");

  writeText(join(project.dir, "runtime-probe.ts"), PLUGIN_RUNTIME_PROBE);
  const ran = runBun(project.dir, ["runtime-probe.ts"], timeoutMs, rb.evidence, "runtime:plugin-sdk");
  let runtimeOk = ran.ok && ran.stderr.trim() === "";
  if (runtimeOk) {
    try {
      const report = JSON.parse(ran.stdout.trim()) as Record<string, unknown>;
      runtimeOk =
        report["nowIsDate"] === true &&
        report["manualMs"] === 5000 &&
        report["timeZone"] === "UTC" &&
        report["roleUser"] === true &&
        report["capability"] === "contribute_tools" &&
        report["secretScheme"] === "env" &&
        report["secretPath"] === "TOKEN" &&
        report["secretFlag"] === true &&
        report["errorCode"] === "unsupported" &&
        report["issueWrite"] === "issue_write" &&
        report["schemaPresent"] === true &&
        Array.isArray(report["factories"]) &&
        report["factories"].every((value) => value === "function" || value === "object");
    } catch {
      runtimeOk = false;
    }
  }
  rb.push("runtime:plugin-sdk", runtimeOk, runtimeOk ? "public runtime values (clocks, AiRole, PluginCapability, secrets, schema, error, yaml, Cordis factories) work under Bun" : outputSummary(ran));

  const exampleDir = join(examplesRoot, "plugin");
  const requiredFiles = ["package.json", join("src", "index.ts")];
  const missingRequired = requiredFiles.filter((file) => !existsSync(join(exampleDir, file)));
  if (missingRequired.length > 0) {
    rb.push("example:plugin:present", false, `examples/plugin is required (missing ${missingRequired.map((file) => posix(file)).join(", ")} in ${exampleDir})`);
    return "missing";
  }
  const declared = copyExampleTree(exampleDir, project.dir);
  const manifestPath = join(project.dir, "package.json");
  const manifestRead = readJsonFile(manifestPath, "plugin example package.json");
  const manifestProblems: string[] = [];
  let examplePkg: Record<string, unknown> = {};
  if (!manifestRead.ok) {
    manifestProblems.push(manifestRead.problem);
  } else {
    examplePkg = manifestRead.value;
    if ("workspaces" in examplePkg) manifestProblems.push("package.json must not declare workspaces");
    const fields = ["dependencies", "peerDependencies", "devDependencies"] as const;
    for (const field of fields) {
      const map = isRecord(examplePkg[field]) ? examplePkg[field] : {};
      for (const [name, range] of Object.entries(map)) {
        if (typeof range !== "string") continue;
        if (isLocalRange(range)) manifestProblems.push(`${field}.${name} uses local range ${range}`);
        if (name.startsWith("@agent-harness/") && name !== EXTERNAL_SDK_NAMES["plugin-sdk"]) manifestProblems.push(`${field}.${name} is not the plugin SDK`);
      }
    }
    const sdkRange = isRecord(examplePkg["dependencies"]) && typeof examplePkg["dependencies"][EXTERNAL_SDK_NAMES["plugin-sdk"]] === "string"
      ? examplePkg["dependencies"][EXTERNAL_SDK_NAMES["plugin-sdk"]] as string
      : isRecord(examplePkg["peerDependencies"]) && typeof examplePkg["peerDependencies"][EXTERNAL_SDK_NAMES["plugin-sdk"]] === "string"
        ? examplePkg["peerDependencies"][EXTERNAL_SDK_NAMES["plugin-sdk"]] as string
        : undefined;
    if (sdkRange === undefined) manifestProblems.push("package.json does not declare @agent-harness/plugin-sdk");
    else if (!versionSatisfies(project.sdkVersion, sdkRange)) manifestProblems.push(`@agent-harness/plugin-sdk ${sdkRange} does not accept ${project.sdkVersion}`);
  }
  rb.push("example:plugin:manifest", manifestProblems.length === 0, manifestProblems.length === 0 ? `examples/plugin declares @agent-harness/plugin-sdk ${project.sdkVersion} without workspace links (${declared.length} files copied)` : manifestProblems.join("; "));

  const sourceProblems: string[] = [];
  for (const rel of declared) {
    if (!/\.(?:ts|tsx|js|mjs|jsx)$/.test(rel)) continue;
    const full = join(project.dir, rel);
    const text = readFileSync(full, "utf8");
    for (const specifier of moduleSpecifiers(full, text)) {
      if (!specifier.startsWith("@agent-harness/")) continue;
      if (specifier === EXTERNAL_SDK_NAMES["plugin-sdk"]) continue;
      sourceProblems.push(`${rel} imports ${specifier}`);
    }
  }
  rb.push("example:plugin:public-imports", sourceProblems.length === 0, sourceProblems.length === 0 ? "examples/plugin imports only the public @agent-harness/plugin-sdk entry" : sourceProblems.join("; "));

  const sources = declared.filter((rel) => /\.(?:ts|tsx)$/.test(rel));
  if (sources.length > 0) {
    if (existsSync(join(project.dir, "tsconfig.json"))) {
      verifyTypecheck(project, tscBin, "tsconfig.json", timeoutMs, rb, "example:plugin:types", "examples/plugin tsconfig.json");
    } else {
      writeTsConfig(join(project.dir, "tsconfig.example.json"), sources, { jsx: "react-jsx" });
      verifyTypecheck(project, tscBin, "tsconfig.example.json", timeoutMs, rb, "example:plugin:types", "examples/plugin published-type check");
    }
  }
  if (declared.includes("disposable.test.ts")) {
    const ranExample = runBun(project.dir, ["test", "disposable.test.ts"], timeoutMs, rb.evidence, "example:plugin:test");
    rb.push("example:plugin:test", ranExample.ok, ranExample.ok ? "examples/plugin disposable.test.ts ran offline against the released plugin SDK and Cordis peer" : outputSummary(ranExample));
  }
  return "verified";
}

function verifyUiSdk(
  root: string,
  project: FixtureProject,
  packageManifest: PackageManifest,
  examplesRoot: string,
  timeoutMs: number,
  rb: CheckSink,
): string {
  verifyResolution(project, packageManifest, timeoutMs, rb);
  const exampleDir = join(examplesRoot, "ui-plugin");
  const hasExample = existsSync(join(exampleDir, "src", "index.tsx"));
  if (!hasExample) {
    rb.push("example:ui-plugin:present", false, `examples/ui-plugin/src/index.tsx not found in ${exampleDir}`);
  } else {
    // The example files form the project root; its package.json is the clean consumer manifest.
    copyExampleTree(exampleDir, project.dir);
    const manifestRead = readJsonFile(join(project.dir, "package.json"), "ui example package.json");
    const manifestProblems: string[] = [];
    if (!manifestRead.ok) {
      manifestProblems.push(manifestRead.problem);
    } else {
      const examplePkg = manifestRead.value;
      if ("workspaces" in examplePkg) manifestProblems.push("package.json must not declare workspaces");
      const deps = isRecord(examplePkg["dependencies"]) ? examplePkg["dependencies"] : {};
      for (const [name, range] of Object.entries(deps)) {
        if (typeof range !== "string") continue;
        if (isLocalRange(range)) manifestProblems.push(`dependencies.${name} uses local range ${range}`);
        if (name.startsWith("@agent-harness/") && name !== EXTERNAL_SDK_NAMES["ui-sdk"]) manifestProblems.push(`dependencies.${name} is not the UI SDK`);
      }
      const sdkRange = typeof deps[EXTERNAL_SDK_NAMES["ui-sdk"]] === "string" ? deps[EXTERNAL_SDK_NAMES["ui-sdk"]] as string : undefined;
      if (sdkRange === undefined) manifestProblems.push("package.json does not declare @agent-harness/ui-sdk");
      else if (!versionSatisfies(project.sdkVersion, sdkRange)) manifestProblems.push(`@agent-harness/ui-sdk ${sdkRange} does not accept ${project.sdkVersion}`);
      const reactRange = typeof deps["react"] === "string" ? deps["react"] as string : undefined;
      const stagedReact = projectStagedVersion(project, "react");
      if (reactRange !== undefined && stagedReact !== null && !versionSatisfies(stagedReact, reactRange)) manifestProblems.push(`staged react@${stagedReact} does not satisfy ${reactRange}`);
    }
    rb.push("example:ui-plugin:manifest", manifestProblems.length === 0, manifestProblems.length === 0 ? "examples/ui-plugin declares @agent-harness/ui-sdk and the host react peer without workspace links" : manifestProblems.join("; "));
    const exampleSource = join(project.dir, "src", "index.tsx");
    const sourceProblems: string[] = [];
    for (const specifier of moduleSpecifiers(exampleSource, readFileSync(exampleSource, "utf8"))) {
      if (specifier === "react" || specifier === EXTERNAL_SDK_NAMES["ui-sdk"] || specifier.startsWith(`${EXTERNAL_SDK_NAMES["ui-sdk"]}/`)) continue;
      sourceProblems.push(`src/index.tsx imports ${specifier}`);
    }
    rb.push("example:ui-plugin:public-imports", sourceProblems.length === 0, sourceProblems.length === 0 ? "examples/ui-plugin/src/index.tsx imports only @agent-harness/ui-sdk and react" : sourceProblems.join("; "));
  }

  // Public declaration consumer: every explicit export entry.
  writeText(join(project.dir, "consumer.tsx"), UI_CONSUMER_TYPES);
  writeTsConfig(join(project.dir, "tsconfig.consumer.json"), ["consumer.tsx"], { jsx: "react-jsx" });
  const tscBin = join(project.dir, "node_modules", "typescript", "bin", "tsc");
  if (existsSync(tscBin)) {
    verifyTypecheck(project, tscBin, "tsconfig.consumer.json", timeoutMs, rb, "types:ui-sdk", "public declarations (all explicit entries) using declared typescript");
  } else {
    rb.push("types:ui-sdk", false, "declared typescript compiler missing in fixture node_modules");
  }

  // Browser-safe public entries bundle for the browser and bind host React components.
  writeText(join(project.dir, "ui-browser-entry.ts"), UI_BROWSER_ENTRY);
  const built = awaitBunBuild(project.dir, ["ui-browser-entry.ts"], join(project.dir, "ui-browser-out"), "browser", rb.evidence);
  rb.push("browser:ui-sdk:bundle", built.ok, built.ok ? "Bun.build target browser bundled root, Factory and Components from local fixture copies" : built.problem);
  if (built.ok) {
    const code = readFileSync(built.path, "utf8");
    const problems: string[] = [];
    for (const specifier of moduleSpecifiers(built.path, code)) {
      if (!specifier.startsWith(".")) problems.push(`bundle keeps external import ${specifier}`);
    }
    for (const [label, pattern] of FORBIDDEN_UI_BROWSER) if (pattern.test(code)) problems.push(`bundle contains ${label}`);
    if (!code.includes("__AGENT_HARNESS_UI__")) problems.push("bundle does not read the host UI object");
    if (/\bReact\b|react-dom|jsx-runtime/.test(code)) problems.push("bundle contains a bundled React runtime");
    rb.push("browser:ui-sdk:safe", problems.length === 0, problems.length === 0 ? `browser bundle ${Buffer.byteLength(code)} bytes reads __AGENT_HARNESS_UI__ with no bundled React or Node/Bun runtime` : [...new Set(problems)].join("; "));
    writeText(join(project.dir, "ui-browser-probe.ts"), UI_BROWSER_PROBE);
    const ran = runBun(project.dir, ["ui-browser-probe.ts", built.path], timeoutMs, rb.evidence, "browser:ui-sdk:run");
    let ok = ran.ok && ran.stderr.trim() === "";
    try {
      const report = JSON.parse(ran.stdout.trim()) as Record<string, unknown>;
      ok = ok && report["buttonIdentity"] === true && report["cardIdentity"] === true && report["badgeIdentity"] === true && report["rootPassthrough"] === true && report["factoryPassthrough"] === true && typeof report["components"] === "number" && report["rootManufacturer"] === "function" && report["factoryManufacturer"] === "function";
    } catch {
      ok = false;
    }
    rb.push("browser:ui-sdk:run", ok, ok ? "browser bundle components are the host identities and both defineUiModule entries pass through a factory" : outputSummary(ran));
  }

  if (!hasExample) return "missing";

  // Build and typecheck the example using its documented offline build command.
  const builtExample = runBun(project.dir, ["node_modules/@agent-harness/ui-sdk/src/BuildCli.ts", "."], timeoutMs, rb.evidence, "example:ui-plugin:build");
  const modulePath = join(project.dir, "module.js");
  const buildOk = builtExample.ok && builtExample.stderr.trim() === "" && !builtExample.stdout.includes("problem:") && existsSync(modulePath);
  rb.push("example:ui-plugin:build", buildOk, buildOk ? "released BuildCli bundled and typechecked examples/ui-plugin offline with its declared typescript" : outputSummary(builtExample));
  if (buildOk) {
    const text = readFileSync(modulePath, "utf8");
    const problems: string[] = [];
    if (!text.includes("__AGENT_HARNESS_UI__")) problems.push("module does not read __AGENT_HARNESS_UI__");
    if (!/__AGENT_HARNESS_UI__\.ui\./.test(text)) problems.push("module does not reference host ui components");
    if (!/__AGENT_HARNESS_UI__\.jsxRuntime\./.test(text)) problems.push("module does not reference host jsxRuntime");
    if (/\bReact\b|react-dom|ReactCurrentDispatcher|Invalid hook call/.test(text)) problems.push("module retains React runtime");
    for (const [label, pattern] of FORBIDDEN_UI_BROWSER) if (pattern.test(text)) problems.push(`module contains ${label}`);
    for (const specifier of moduleSpecifiers(modulePath, text)) {
      if (!specifier.startsWith(".")) problems.push(`module keeps external import ${specifier}`);
    }
    if (text.includes(root) || text.includes(posix(root))) problems.push("module embeds repository path");
    rb.push("example:ui-plugin:module", problems.length === 0, problems.length === 0 ? `module.js ${Buffer.byteLength(text)} bytes uses the host React identity and has no server runtime` : [...new Set(problems)].join("; "));
    writeText(join(project.dir, "ui-example-host-probe.ts"), UI_EXAMPLE_HOST_PROBE);
    const ran = runBun(project.dir, ["ui-example-host-probe.ts", modulePath], timeoutMs, rb.evidence, "example:ui-plugin:run");
    let ok = ran.ok && ran.stderr.trim() === "";
    try {
      const report = JSON.parse(ran.stdout.trim()) as { hookCalls: number; setterCalls: number; present: Record<string, boolean>; badgeChild: unknown; toasts: string[] };
      ok = ok && report.hookCalls === 1 && report.setterCalls === 1 && Object.values(report.present).every((value) => value === true) && report.badgeChild === "light" && report.toasts.includes("Hello from the example (1)");
    } catch {
      ok = false;
    }
    rb.push("example:ui-plugin:run", ok, ok ? "built module rendered under a host React object, wired button toast and theme badge" : outputSummary(ran));
  }
  return "verified";
}

function projectStagedVersion(project: FixtureProject, name: string): string | null {
  const read = readJsonFile(join(project.dir, "node_modules", ...name.split("/"), "package.json"), name);
  return read.ok && typeof read.value["version"] === "string" ? read.value["version"] : null;
}

export function parseVerifyArgs(argv: readonly string[]): { readonly out?: string; readonly keepStage: boolean; readonly evidence?: string } {
  let out: string | undefined;
  let keepStage = false;
  let evidence: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === "--out") {
      const value = argv[++index];
      if (value === undefined || value === "" || value.startsWith("--")) throw new Error("--out needs a directory");
      out = value;
    } else if (arg === "--evidence") {
      const value = argv[++index];
      if (!value || value.startsWith("--") || evidence !== undefined) throw new Error("--evidence needs one fresh directory");
      evidence = value;
    } else if (arg === "--keep-stage") {
      keepStage = true;
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown flag ${arg}`);
    } else {
      throw new Error(`unexpected argument ${arg}`);
    }
  }
  return { ...(out === undefined ? {} : { out }), keepStage, ...(evidence === undefined ? {} : { evidence }) };
}

export type OwnedExternalSdkStage = { readonly path: string; readonly parent: string; readonly dev: bigint; readonly ino: bigint };
export function createExternalSdkStage(parent: string): OwnedExternalSdkStage {
  parent = sdkEvidencePath(resolve(parent), true);
  mkdirSync(parent, { recursive: true }); sdkEvidencePath(parent);
  const path = mkdtempSync(join(parent, "ah-external-sdks-")), stat = lstatSync(path, { bigint: true });
  return { path, parent, dev: stat.dev, ino: stat.ino };
}

/** Sealing precedes disposition: successful replay is retained; failed owned work is removed. */
export async function settleExternalSdkStage(report: ExternalSdkReport, stage: OwnedExternalSdkStage | undefined, keepStage: boolean,
  evidence?: Pick<ExternalSdkEvidenceCapture, "finish" | "failed">, log: (line: string) => void = () => {}) {
  let result = report, retained = stage !== undefined;
  const messages: string[] = [];
  const fail = (id: string, error: unknown) => {
    const detail = errorMessage(error);
    result.checks.push({ id, ok: false, detail }); result.failures.push(`${id}: ${detail}`);
    result = { ...result, ok: false }; messages.push(`FAIL ${id}: ${detail}`);
  };
  if (evidence && result.ok) {
    try { await evidence.finish(result); } catch (error) { fail("evidence:complete", error); }
  }
  if (stage && !keepStage && !(evidence && result.ok)) {
    try {
      sdkEvidencePath(stage.path, true);
      if (dirname(stage.path) !== stage.parent || !stage.path.slice(stage.parent.length + 1).startsWith("ah-external-sdks-")) throw new Error("Stage ownership path differs");
      if (existsSync(stage.path)) {
        const stat = lstatSync(stage.path, { bigint: true });
        if (!stat.isDirectory() || stat.dev !== stage.dev || stat.ino !== stage.ino) throw new Error("Owned stage identity changed; cleanup refused");
        rmSync(stage.path, { recursive: true, force: true });
      }
      retained = false;
    } catch (error) { fail("stage:cleanup", error); }
  }
  result = { ...result, stageRoot: retained ? stage!.path : "", stageRetained: retained,
    summary: { checks: result.checks.length, passed: result.checks.filter(check => check.ok).length, failed: result.failures.length } };
  if (evidence && !result.ok) evidence.failed(result);
  for (const message of messages) log(message);
  return result;
}

/** Verify all three released SDKs from a supplied output folder using clean offline fixtures. */
export async function verifyExternalSdks(options: ExternalVerifyOptions = {}): Promise<ExternalSdkReport> {
  const started = Date.now();
  const root = resolve(options.root ?? ROOT);
  const out = resolve(options.out === undefined ? join(root, EXTERNAL_SDK_OUT_DEFAULT) : isAbsolute(options.out) ? options.out : join(root, options.out));
  const evidence = options.evidence === undefined ? undefined : await ExternalSdkEvidenceCapture.start(root, out, resolve(root, options.evidence));
  const userLog = options.log ?? ((line: string) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${line}`));
  const log = (line: string): void => { evidence?.line(line); userLog(line); };
  const timeoutMs = options.timeoutMs ?? 90_000;
  const examplesRoot = resolve(options.examplesRoot ?? join(root, "examples"));
  const checks: ExternalCheck[] = [];
  const failures: string[] = [];
  const sink: CheckSink = {
    evidence,
    checks,
    failures,
    push: (id, ok, detail) => {
      checks.push({ id, ok, detail });
      if (!ok) failures.push(`${id}: ${detail}`);
      log(`${ok ? "OK  " : "FAIL"} ${id}: ${detail}`);
    },
  };

  const inspection = inspectReleaseOutput(out);
  for (const check of inspection.checks) {
    checks.push(check);
    if (!check.ok) failures.push(`${check.id}: ${check.detail}`);
    log(`${check.ok ? "OK  " : "FAIL"} ${check.id}: ${check.detail}`);
  }
  const manifest = inspection.manifest;
  const manifestVersion = typeof manifest?.version === "string" ? manifest.version : "";
  const examples = { client: "missing", uiPlugin: "missing", plugin: "missing" };
  const workRoot = join(root, "work");
  const stageParent = options.stageParent === undefined ? workRoot : resolve(options.stageParent);
  let ownedStage: OwnedExternalSdkStage | undefined;
  let report!: ExternalSdkReport;
  const staged: Partial<Record<ExternalSdkKind, StagedSdk>> = {};

  const canStage = manifest !== null && EXTERNAL_SDK_KINDS.every((kind) => inspection.packages[kind] !== undefined && existsSync(join(out, "sdks", kind)));
  if (!canStage) {
    sink.push("stage:precondition", false, "release manifest or one of the three SDK folders is unreadable; clean external staging skipped");
    const summary = { checks: checks.length, passed: checks.filter((check) => check.ok).length, failed: failures.length };
    log(`EXTERNAL_SDKS ${JSON.stringify({ ok: false, out, failures: failures.length, checks: checks.length, sha: inspection.sha }) }`);
    const report: ExternalSdkReport = { out, ok: false, checks, failures, sha: inspection.sha, manifestVersion, stageRoot: "", stageRetained: false, staged, examples, summary };
    if (evidence) evidence.failed(report);
    return report;
  }

  try {
    ownedStage = createExternalSdkStage(stageParent);
    const stageRoot = ownedStage.path;
    const insideIgnoredWork = isWithin(stageRoot, workRoot) && resolve(stageRoot) !== resolve(workRoot);
    const outsideRepository = !isWithin(stageRoot, root);
    const allowedLocation = insideIgnoredWork || outsideRepository;
    sink.push("stage:location", allowedLocation, allowedLocation ? `${displayPath(root, stageRoot)} is in the ignored work/ stage area or outside the repository` : `refusing stage ${stageRoot}: inside the repository but outside ignored work/`);
    if (!allowedLocation) throw new Error("stage folder is inside the repository outside ignored work/");

    const barrierNames = evidence ? evidence.fallbackBarrier(stageRoot) : ancestorNodeModulePackages(stageRoot);
    writeFallbackBarrier(stageRoot, barrierNames);
    const shadowedWorkspace = barrierNames.filter((name) => name.startsWith("@agent-harness/")).length;
    sink.push("stage:fallback-barrier", barrierNames.length > 0 && shadowedWorkspace > 0, `shadowed ${barrierNames.length} ancestor node_modules package names (${shadowedWorkspace} workspace names) at stage node_modules so missing fixture packages cannot fall back to the repository`);

    const projects: Partial<Record<ExternalSdkKind, FixtureProject>> = {};
    for (const kind of EXTERNAL_SDK_KINDS) {
      const packageManifest = inspection.packages[kind]!;
      const one = stageOneSdk(root, out, kind, packageManifest, stageRoot, barrierNames, timeoutMs, sink);
      if (one.project !== null) {
        projects[kind] = one.project;
        evidence?.register(kind, one.project.dir, one.project.sdkDir, join(out, "sdks", kind), packageManifest.exports, manifest.sdks?.[kind]?.files ?? {}, one.project.blockedResolution);
      }
      if (one.staged !== null) staged[kind] = one.staged;
    }

    if (projects["client-sdk"] !== undefined) {
      examples.client = verifyClientSdk(root, projects["client-sdk"]!, inspection.packages["client-sdk"]!, examplesRoot, timeoutMs, sink);
    } else {
      sink.push("stage:client-sdk:fixture", false, "client SDK fixture was not staged");
    }
    if (projects["plugin-sdk"] !== undefined) {
      examples.plugin = verifyPluginSdk(root, projects["plugin-sdk"]!, inspection.packages["plugin-sdk"]!, examplesRoot, timeoutMs, sink);
    } else {
      sink.push("stage:plugin-sdk:fixture", false, "plugin SDK fixture was not staged");
    }
    if (projects["ui-sdk"] !== undefined) {
      examples.uiPlugin = verifyUiSdk(root, projects["ui-sdk"]!, inspection.packages["ui-sdk"]!, examplesRoot, timeoutMs, sink);
    } else {
      sink.push("stage:ui-sdk:fixture", false, "UI SDK fixture was not staged");
    }
  } catch (error) {
    sink.push("stage:exception", false, errorMessage(error));
  } finally {
    const summary = { checks: checks.length, passed: checks.filter(check => check.ok).length, failed: failures.length };
    report = await settleExternalSdkStage({ out, ok: failures.length === 0, checks, failures, sha: inspection.sha, manifestVersion,
      stageRoot: ownedStage?.path ?? "", stageRetained: ownedStage !== undefined, staged, examples, summary }, ownedStage, options.keepStage === true, evidence, log);
  }
  const { ok } = report;
  log(`EXTERNAL_SDKS ${JSON.stringify({ ok, out, summary: report.summary, sha: inspection.sha.map((record) => ({ kind: record.kind, files: record.files, verified: record.verified, mismatched: record.mismatched.length, missing: record.missingOnDisk.length, extra: record.extraOnDisk.length, integrityOk: record.integrityOk })), examples, retained: report.stageRetained ? report.stageRoot : false })}`);
  return report;
}

async function main(): Promise<void> {
  const args = parseVerifyArgs(process.argv.slice(2));
  const timer = setTimeout(() => {
    console.error("STALE: verify-external-sdks");
    process.exit(1);
  }, 300_000);
  try {
    const report = await verifyExternalSdks({ out: args.out, keepStage: args.keepStage, evidence: args.evidence });
    if (!report.ok) process.exit(1);
  } finally {
    clearTimeout(timer);
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(errorMessage(error));
    process.exit(1);
  });
}
