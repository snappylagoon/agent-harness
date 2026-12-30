import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { resolveSdkRoot, type SdkKind } from "./PluginSdkPaths";

const ROOT = resolve(import.meta.dir, "..");

export const SDK_RELEASE_KINDS = ["client-sdk", "plugin-sdk", "ui-sdk"] as const;
export type SdkReleaseKind = (typeof SDK_RELEASE_KINDS)[number];
export type SdkLog = (line: string) => void;

export type SdkReleaseDefinition = {
  readonly name: string;
  readonly sdk: SdkKind;
  /** Output folder relative to the dist root. */
  readonly outDir: string;
  /** Producer module under the repository `scripts/` folder; loaded lazily only when releasing. */
  readonly module: string;
  readonly exportName: string;
};

/**
 * The three public SDK releases. Client and UI producers are sibling modules
 * that land independently; they are imported lazily inside a release so a
 * partial checkout still type-checks and unrelated commands keep working.
 */
export const SDK_RELEASES: Readonly<Record<SdkReleaseKind, SdkReleaseDefinition>> = {
  "client-sdk": { name: "@agent-harness/client-sdk", sdk: "client", outDir: "sdks/client-sdk", module: "ClientSdkRelease.ts", exportName: "releaseClientSdk" },
  "plugin-sdk": { name: "@agent-harness/plugin-sdk", sdk: "plugin", outDir: "sdks/plugin-sdk", module: "PluginSdkRelease.ts", exportName: "runRelease" },
  "ui-sdk": { name: "@agent-harness/ui-sdk", sdk: "ui", outDir: "sdks/ui-sdk", module: "UiSdkRelease.ts", exportName: "releaseUiSdk" },
};

/** Default layout relative to the dist root. */
export const SDK_RELEASE_DIR = "dist/sdks";
export const COMPATIBILITY_MANIFEST_PATH = "dist/manifests/compatibility.json";
export const COMPATIBILITY_SCHEMA_VERSION = 1;

const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const DEPENDENCY_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"] as const;
const SOURCE_CONDITION = "repo";
const LOCAL_RANGE = /^(?:workspace|file|link|portal):/;

export type SdkReleaseProducer = (out: string, log: SdkLog) => Promise<void>;
export type SdkReleaseProducers = Partial<Record<SdkReleaseKind, SdkReleaseProducer>>;

export type SdkReleaseOptions = {
  /** Dist root; defaults to `<repository root>/dist`. */
  readonly out?: string;
  readonly root?: string;
  readonly log?: SdkLog;
  /** Opt-in parent capture around the unchanged public release command. */
  readonly evidence?: string;
  /** Base for portable evidence references; defaults to this checkout. */
  readonly evidenceRoot?: string;
  /** Test seam: replace one or more producers instead of loading the sibling modules. */
  readonly producers?: SdkReleaseProducers;
};

export type HostContract = {
  readonly name: string;
  readonly version: string;
  readonly protocol: { readonly current: number; readonly min: number; readonly max: number };
  readonly uiContract: number;
};

export type ReleasedFile = { readonly sha256: string; readonly size: number };

export type ReleasedSdkCompatibility = {
  readonly host: {
    readonly name: string;
    readonly version: string;
    readonly protocol?: { readonly current: number; readonly min: number; readonly max: number };
    readonly uiContract?: number;
  };
  readonly peers: Readonly<Record<string, string>>;
};

export type ReleasedSdk = {
  readonly name: string;
  readonly version: string;
  readonly path: string;
  readonly exports: Readonly<Record<string, unknown>>;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly peerDependencies: Readonly<Record<string, string>>;
  readonly compatibility: ReleasedSdkCompatibility;
  readonly integrity: string;
  readonly files: Readonly<Record<string, ReleasedFile>>;
};

export type CompatibilityManifest = {
  readonly schemaVersion: number;
  readonly name: string;
  readonly version: string;
  readonly generatedBy: string;
  readonly host: HostContract;
  readonly sdks: Record<SdkReleaseKind, ReleasedSdk>;
};

export type SdkOutputExpectation = { readonly kind: SdkReleaseKind; readonly name: string; readonly version: string };

export type SdkInspection = { readonly ok: true; readonly sdk: ReleasedSdk } | { readonly ok: false; readonly problems: readonly string[] };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonObject(file: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${label}: cannot read ${file}: ${errorMessage(error)}`);
  }
  if (!isRecord(parsed)) throw new Error(`${label}: ${file} must be a JSON object`);
  return parsed;
}

/** Read a numeric `export const NAME = <number>;` literal without executing the module. */
function numericExport(file: string, name: string): number {
  if (!existsSync(file)) throw new Error(`missing contract source ${file}`);
  const match = new RegExp(`export\\s+const\\s+${name}\\s*=\\s*(\\d+)\\s*(?:;|\\n|$)`).exec(readFileSync(file, "utf8"));
  if (match === null) throw new Error(`missing numeric contract ${name} in ${file}`);
  const value = Number(match[1]);
  if (!Number.isSafeInteger(value)) throw new Error(`invalid numeric contract ${name} in ${file}`);
  return value;
}

/**
 * The host contract a release is built against, read from its existing owners:
 * the root package manifest, the protocol wire version and the UI contract.
 */
export function hostContract(root: string = ROOT): HostContract {
  const manifestFile = join(root, "package.json");
  const pkg = readJsonObject(manifestFile, "host manifest");
  if (typeof pkg["name"] !== "string" || pkg["name"].trim() === "") throw new Error("host manifest has no package name");
  if (typeof pkg["version"] !== "string" || pkg["version"].trim() === "") throw new Error("host manifest has no version");
  const versionFile = join(root, "packages/protocol/src/wire/Version.ts");
  const uiFile = join(root, "packages/protocol/src/wire/Ui.ts");
  return {
    name: pkg["name"],
    version: pkg["version"],
    protocol: {
      current: numericExport(versionFile, "PROTOCOL_VERSION"),
      min: numericExport(versionFile, "PROTOCOL_MIN_VERSION"),
      max: numericExport(versionFile, "PROTOCOL_MAX_VERSION"),
    },
    uiContract: numericExport(uiFile, "UI_CONTRACT"),
  };
}

export type SdkSourceVersions = Record<SdkReleaseKind, string>;

/** Source package versions resolved by stable manifest identity, independent of workspace folder. */
export function sourceSdkVersions(root: string = ROOT): SdkSourceVersions {
  const versions = {} as Record<SdkReleaseKind, string>;
  for (const kind of SDK_RELEASE_KINDS) {
    const definition = SDK_RELEASES[kind];
    const dir = resolveSdkRoot(definition.sdk, root);
    const pkg = readJsonObject(join(dir, "package.json"), `source manifest of ${definition.name}`);
    if (pkg["name"] !== definition.name) {
      throw new Error(`source SDK folder ${dir} declares ${JSON.stringify(pkg["name"])}, expected ${JSON.stringify(definition.name)}`);
    }
    const version = pkg["version"];
    if (typeof version !== "string" || !SEMVER.test(version)) {
      throw new Error(`source SDK ${definition.name} has invalid version ${JSON.stringify(version)}`);
    }
    versions[kind] = version;
  }
  return versions;
}

/** Coordinate versions initially: every SDK in one release set shares one version. */
export function coordinatedVersion(versions: SdkSourceVersions): string {
  const distinct = [...new Set(SDK_RELEASE_KINDS.map((kind) => versions[kind]))];
  if (distinct.length !== 1) {
    throw new Error(`SDK releases need one coordinated version: ${SDK_RELEASE_KINDS.map((kind) => `${kind} ${versions[kind]}`).join(", ")}`);
  }
  const version = distinct[0]!;
  if (!SEMVER.test(version)) throw new Error(`coordinated SDK version ${JSON.stringify(version)} is not a release version`);
  return version;
}

/**
 * Integrity over every released file: `sha256:` of the sorted
 * `<file sha256>  <relative path>\n` listing (the sha256sum format).
 */
export function releaseIntegrity(files: Readonly<Record<string, ReleasedFile>>): string {
  const listing = Object.keys(files)
    .sort()
    .map((path) => `${files[path]!.sha256}  ${path}\n`)
    .join("");
  return `sha256:${createHash("sha256").update(listing).digest("hex")}`;
}

function hashBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isWithinDirectory(file: string, dir: string): boolean {
  const rel = relative(resolve(dir), resolve(file));
  return rel === "" || (rel !== ".." && !rel.startsWith("..\\") && !rel.startsWith("../") && !isAbsolute(rel));
}

function collectReleaseFiles(dir: string): { readonly files: Record<string, ReleasedFile>; readonly problems: readonly string[] } {
  const files: Record<string, ReleasedFile> = {};
  const problems: string[] = [];
  const walk = (current: string): void => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = join(current, entry.name);
      const rel = relative(dir, full).replaceAll("\\", "/");
      let stat;
      try {
        stat = lstatSync(full);
      } catch (error) {
        problems.push(`cannot inspect release artifact ${rel}: ${errorMessage(error)}`);
        continue;
      }
      if (stat.isSymbolicLink()) {
        problems.push(`release artifact is a symbolic link: ${rel}`);
        continue;
      }
      if (stat.isDirectory()) {
        walk(full);
        continue;
      }
      if (!stat.isFile()) {
        problems.push(`release artifact is not a regular file: ${rel}`);
        continue;
      }
      const bytes = readFileSync(full);
      files[rel] = { sha256: hashBytes(bytes), size: bytes.length };
    }
  };
  walk(dir);
  return { files, problems };
}

type ExportTarget = { readonly key: string; readonly condition: string; readonly target: string };

function collectExportTargets(key: string, value: unknown, condition: string, targets: ExportTarget[], problems: string[]): void {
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
      if (name === SOURCE_CONDITION) {
        problems.push(`exports["${key}"] exposes the source-only "${SOURCE_CONDITION}" condition`);
        continue;
      }
      collectExportTargets(key, nested, condition === "" ? name : `${condition}.${name}`, targets, problems);
    }
    return;
  }
  problems.push(`exports["${key}"] has an unsupported target under ${condition || "."}`);
}

function firstTarget(value: unknown, conditions: readonly string[]): string | undefined {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return undefined;
  for (const condition of conditions) {
    const nested = value[condition];
    if (typeof nested === "string") return nested;
  }
  return undefined;
}

function stringMap(value: unknown, field: string, problems: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  if (value === undefined) return map;
  if (!isRecord(value)) {
    problems.push(`package.json ${field} must be an object`);
    return map;
  }
  for (const [name, range] of Object.entries(value)) {
    if (typeof range !== "string" || range.trim() === "") {
      problems.push(`package.json ${field}.${name} must be a non-empty range`);
      continue;
    }
    map[name] = range;
  }
  return map;
}

function isLocalRange(range: string): boolean {
  return LOCAL_RANGE.test(range) || range.startsWith(".") || range.startsWith("/") || isAbsolute(range);
}

/** Check a producer's output folder against the release contract and hash its artifacts. */
export function inspectSdkOutput(
  dir: string,
  expected: SdkOutputExpectation,
  host: HostContract,
  outRoot: string,
): SdkInspection {
  if (!existsSync(dir)) return { ok: false, problems: [`release directory is missing: ${dir}`] };
  if (!statSync(dir).isDirectory()) return { ok: false, problems: [`release path is not a directory: ${dir}`] };
  const manifestFile = join(dir, "package.json");
  if (!existsSync(manifestFile)) return { ok: false, problems: [`missing package.json in ${dir}`] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestFile, "utf8"));
  } catch (error) {
    return { ok: false, problems: [`package.json is not valid JSON: ${errorMessage(error)}`] };
  }
  if (!isRecord(parsed)) return { ok: false, problems: ["package.json must be a JSON object"] };
  const pkg = parsed;
  const problems: string[] = [];

  if (pkg["name"] !== expected.name) {
    problems.push(`package.json name ${JSON.stringify(pkg["name"])} must be ${JSON.stringify(expected.name)}`);
  }
  const version = pkg["version"];
  if (typeof version !== "string" || !SEMVER.test(version)) {
    problems.push(`package.json version ${JSON.stringify(version)} is not a release version`);
  } else if (version !== expected.version) {
    problems.push(`package.json version ${version} must equal the coordinated version ${expected.version}`);
  }

  const dependencyMaps: Record<(typeof DEPENDENCY_FIELDS)[number], Record<string, string>> = {
    dependencies: {},
    peerDependencies: {},
    optionalDependencies: {},
  };
  for (const field of DEPENDENCY_FIELDS) {
    const ranges = stringMap(pkg[field], field, problems);
    dependencyMaps[field] = ranges;
    for (const [name, range] of Object.entries(ranges)) {
      if (isLocalRange(range)) {
        problems.push(`package.json ${field}.${name} uses a local or workspace range: ${range}`);
      }
    }
  }
  const dependencies = dependencyMaps.dependencies;
  const peerDependencies = dependencyMaps.peerDependencies;
  const exportsField = pkg["exports"];
  if (!isRecord(exportsField)) {
    problems.push("package.json exports must be an object of explicit entries");
  } else {
    if (!Object.hasOwn(exportsField, ".")) problems.push('package.json exports has no "." entry');
    const targets: ExportTarget[] = [];
    for (const [key, value] of Object.entries(exportsField)) collectExportTargets(key, value, "", targets, problems);
    for (const { key, condition, target } of targets) {
      const label = `exports["${key}"]${condition === "" ? "" : ` (${condition})`}`;
      if (!target.startsWith("./")) {
        problems.push(`${label} target ${JSON.stringify(target)} must start with "./"`);
        continue;
      }
      if (target.includes("\\")) {
        problems.push(`${label} target ${JSON.stringify(target)} must use forward slashes`);
        continue;
      }
      if (/(?:^|\/)src\//.test(target)) {
        problems.push(`${label} target ${JSON.stringify(target)} points into source`);
        continue;
      }
      if (/\.tsx?$/.test(target) && !/\.d\.[cm]?ts$/.test(target)) {
        problems.push(`${label} target ${JSON.stringify(target)} is TypeScript source, not a release artifact`);
        continue;
      }
      const resolved = resolve(dir, target);
      if (!isWithinDirectory(resolved, dir)) {
        problems.push(`${label} target ${JSON.stringify(target)} escapes the release folder`);
        continue;
      }
      if (target.includes("*")) continue;
      if (!existsSync(resolved)) {
        problems.push(`${label} target ${JSON.stringify(target)} is missing`);
        continue;
      }
      const stat = statSync(resolved);
      if (!stat.isFile()) {
        problems.push(`${label} target ${JSON.stringify(target)} is not a file`);
      } else if (stat.size === 0) {
        problems.push(`${label} target ${JSON.stringify(target)} is empty`);
      }
    }

    const rootExport = exportsField["."];
    const runtimeTarget = firstTarget(rootExport, ["default", "import", "bun", "node", "require"]);
    if (runtimeTarget === undefined) {
      problems.push('package.json exports["."] has no runtime target (default, import, bun, node or require)');
    } else if (!/\.(?:js|mjs|cjs)$/.test(runtimeTarget)) {
      problems.push(`package.json exports["."] runtime target ${JSON.stringify(runtimeTarget)} must be a JavaScript artifact`);
    }
    const typesTarget =
      (isRecord(rootExport) && typeof rootExport["types"] === "string" ? rootExport["types"] : undefined) ??
      (typeof pkg["types"] === "string" ? pkg["types"] : undefined);
    if (typesTarget === undefined) {
      problems.push('package.json has no declarations target for "." (exports["."].types or types)');
    } else if (!/\.d\.[cm]?ts$/.test(typesTarget)) {
      problems.push(`package.json declarations target ${JSON.stringify(typesTarget)} must be a declaration file`);
    }
  }

  const collected = collectReleaseFiles(dir);
  problems.push(...collected.problems);
  if (problems.length > 0) return { ok: false, problems };
  if (!isRecord(exportsField)) return { ok: false, problems: ["package.json exports must be an object of explicit entries"] };
  if (!Object.hasOwn(collected.files, "package.json")) return { ok: false, problems: ["package.json is missing from the release artifacts"] };

  const path = relative(outRoot, dir).replaceAll("\\", "/") || ".";
  const compatibility: ReleasedSdkCompatibility = {
    host: {
      name: host.name,
      version: host.version,
      ...(expected.kind === "client-sdk" ? { protocol: host.protocol } : {}),
      ...(expected.kind === "ui-sdk" ? { uiContract: host.uiContract } : {}),
    },
    peers: peerDependencies,
  };
  return {
    ok: true,
    sdk: {
      name: expected.name,
      version: expected.version,
      path,
      exports: exportsField,
      dependencies,
      peerDependencies,
      compatibility,
      integrity: releaseIntegrity(collected.files),
      files: collected.files,
    },
  };
}

/**
 * Load a release producer from `<root>/scripts/<module>` only when it runs.
 * Nothing imports sibling producers at module load, so a checkout without them
 * still type-checks and releases the SDKs it has.
 */
export async function defaultSdkProducer(kind: SdkReleaseKind, root: string = ROOT): Promise<SdkReleaseProducer> {
  const definition = SDK_RELEASES[kind];
  const file = join(root, "scripts", definition.module);
  if (!existsSync(file)) {
    throw new Error(`missing scripts/${definition.module} (expected export ${definition.exportName}); this checkout has no ${kind} release producer yet`);
  }
  let loaded: Record<string, unknown>;
  try {
    loaded = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`cannot load scripts/${definition.module}: ${errorMessage(error)}`);
  }
  const producer = loaded[definition.exportName];
  if (typeof producer !== "function") {
    throw new Error(`scripts/${definition.module} does not export ${definition.exportName}(out: string)`);
  }
  const fn = producer as (...args: unknown[]) => Promise<void> | void;
  if (kind === "plugin-sdk") {
    // Existing plugin SDK producer signature: runRelease(out, log, root).
    return async (out, log) => { await fn(out, log, root); };
  }
  // Sibling producers: releaseClientSdk(out: string), releaseUiSdk(out: string).
  return async (out) => { await fn(out); };
}

function releaseFailure(kind: SdkReleaseKind, error: unknown): Error {
  return new Error(`release of ${kind} failed: ${errorMessage(error)}`);
}

export async function runSdkRelease(options: SdkReleaseOptions = {}): Promise<CompatibilityManifest> {
  if (options.evidence !== undefined) {
    const { captureSdkRelease } = await import("./SdkReleaseEvidence");
    return captureSdkRelease(options);
  }
  if (options.evidenceRoot !== undefined) throw new Error("--evidence-root requires --evidence");
  const started = Date.now();
  const log = options.log ?? console.log;
  const stamp = (step: string): void => log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${step}`);
  const root = resolve(options.root ?? ROOT);
  const outRoot = options.out === undefined ? resolve(root, "dist") : resolve(options.out);
  const manifestFile = join(outRoot, "manifests", "compatibility.json");
  // A failed release must not leave a previous compatibility manifest behind.
  rmSync(manifestFile, { force: true });

  stamp("read host contract");
  const host = hostContract(root);
  stamp("check coordinated SDK versions");
  const versions = sourceSdkVersions(root);
  const version = coordinatedVersion(versions);
  stamp(`coordinated SDK version ${version}`);

  const sdks = {} as Record<SdkReleaseKind, ReleasedSdk>;
  for (const kind of SDK_RELEASE_KINDS) {
    const definition = SDK_RELEASES[kind];
    const out = join(outRoot, definition.outDir);
    stamp(`release ${kind} -> ${relative(root, out).replaceAll("\\", "/") || out}`);
    // Clear stale artifacts so a producer that writes nothing cannot pass.
    rmSync(out, { recursive: true, force: true });
    try {
      const producer = options.producers?.[kind] ?? (await defaultSdkProducer(kind, root));
      await producer(out, log);
    } catch (error) {
      throw releaseFailure(kind, error);
    }
    const inspected = inspectSdkOutput(out, { kind, name: definition.name, version: versions[kind] }, host, outRoot);
    if (!inspected.ok) {
      throw new Error(`release output of ${kind} is invalid:\n${inspected.problems.map((problem) => ` - ${problem}`).join("\n")}`);
    }
    sdks[kind] = inspected.sdk;
    stamp(`verified ${kind}: ${Object.keys(inspected.sdk.files).length} files ${inspected.sdk.integrity}`);
  }

  const manifest: CompatibilityManifest = {
    schemaVersion: COMPATIBILITY_SCHEMA_VERSION,
    name: host.name,
    version,
    generatedBy: "scripts/SdkRelease.ts",
    host,
    sdks,
  };
  stamp("write compatibility manifest");
  mkdirSync(dirname(manifestFile), { recursive: true });
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  stamp(`done -> ${relative(process.cwd(), manifestFile).replaceAll("\\", "/") || "."}`);
  return manifest;
}

export type SdkReleaseArgs = Pick<SdkReleaseOptions, "out" | "evidence" | "evidenceRoot">;

export function parseArgs(argv: readonly string[]): SdkReleaseArgs {
  let out: string | undefined, evidence: string | undefined, evidenceRoot: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === "--out" || arg === "--evidence" || arg === "--evidence-root") {
      const value = argv[++index];
      if (value === undefined || value === "" || value.startsWith("--")) throw new Error(`${arg} needs a directory`);
      if (arg === "--out") out = value;
      else if (arg === "--evidence") evidence = value;
      else evidenceRoot = value;
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown flag ${arg}`);
    } else {
      throw new Error(`unexpected argument ${arg}`);
    }
  }
  if (evidenceRoot !== undefined && evidence === undefined) throw new Error("--evidence-root requires --evidence");
  return { ...(out === undefined ? {} : { out }), ...(evidence === undefined ? {} : { evidence }), ...(evidenceRoot === undefined ? {} : { evidenceRoot }) };
}

async function main(): Promise<void> {
  await runSdkRelease(parseArgs(process.argv.slice(2)));
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(errorMessage(error));
    process.exit(1);
  });
}
