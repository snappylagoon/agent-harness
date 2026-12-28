import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parseCapability } from "@agent-harness/kernel/Capabilities";
import {
  MANIFEST_FILE,
  PACKAGE_FILE,
  hostVersionSatisfies,
  idFromPackageName,
  parsePluginManifest,
  type ManifestError,
  type ManifestErrorCode,
  type PluginManifest,
} from "@agent-harness/kernel/Manifest";

import type { Diagnostic } from "./Types";

/**
 * The manifest half of the plugin boundary lint.
 *
 * `lintManifest` reads one standalone extracted plugin package (a folder with a
 * `package.json`, and usually a `plugin.json`) and reports every violation of the
 * manifest policy: the package must stand alone (no workspace or linked siblings,
 * no bundled SDK/Cordis runtime), its identity must agree with the package name,
 * every mountable entry must map to a public, resolvable export target, the host
 * and SDK peers must be compatible, capabilities must be valid and consistent,
 * and the declared role (single-entry, multi-entry, worker, library) must be
 * structurally coherent.
 *
 * The checker never executes plugin code: it only reads `package.json`,
 * `plugin.json` and the existence of the files those manifests point at. It reuses
 * the kernel's manifest and capability utilities through their narrow public entries
 * so the checker bundles offline without the kernel Boot runtime.
 */

import { SDK_PACKAGE, CORDIS_PACKAGE } from "./Names";
export { SDK_PACKAGE, CORDIS_PACKAGE };

export const ManifestRule = {
  PackageMissing: "package-missing",
  PackageJson: "package-json",
  PackageName: "package-name",
  PackageVersion: "package-version",
  ManifestJson: "manifest-json",
  ManifestInvalid: "manifest-invalid",
  IdentityId: "identity-id",
  IdentityVersion: "identity-version",
  WorkspaceProtocol: "workspace-protocol",
  LinkedSibling: "linked-sibling",
  SdkDependency: "sdk-dependency",
  CordisDependency: "cordis-dependency",
  SdkPeerIncompatible: "sdk-peer-incompatible",
  HostTooOld: "host-too-old",
  RoleMixed: "role-mixed",
  EntryExportMissing: "entry-export-missing",
  EntryExportUnresolved: "entry-export-unresolved",
  EntryUnresolved: "entry-unresolved",
  WorkerExportUnresolved: "worker-export-unresolved",
  CapabilityInvalid: "capability-invalid",
  CapabilityDuplicate: "capability-duplicate",
  CapabilityUnion: "capability-union",
} as const;
export type ManifestRule = (typeof ManifestRule)[keyof typeof ManifestRule];

type JsonRecord = Record<string, unknown>;

type PackageRead =
  | { readonly ok: true; readonly name: string; readonly version: string; readonly deps: JsonRecord; readonly exports: unknown }
  | { readonly ok: false; readonly rule: ManifestRule; readonly specifier: string; readonly fix: string };

type ManifestRead =
  | { readonly ok: true; readonly manifest: PluginManifest }
  | { readonly ok: false; readonly errors: readonly ManifestError[] };

const diagnostic = (rule: ManifestRule, file: string, specifier: string, owner: string, fix: string, line = 1): Diagnostic => ({
  rule,
  file,
  line,
  specifier,
  owner,
  fix,
});

function readJson(file: string): { ok: true; value: unknown } | { ok: false; message: string } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** Collect every dependency declaration of the package, keyed by dependency name. */
function dependencyTables(pkg: JsonRecord): readonly [kind: string, table: JsonRecord][] {
  const out: [string, JsonRecord][] = [];
  for (const kind of ["dependencies", "peerDependencies", "optionalDependencies", "devDependencies"] as const) {
    const table = pkg[kind];
    if (typeof table === "object" && table !== null && !Array.isArray(table)) {
      out.push([kind, table as JsonRecord]);
    }
  }
  return out;
}

function readPackage(root: string): PackageRead {
  const file = join(root, PACKAGE_FILE);
  if (!existsSync(file)) {
    return { ok: false, rule: ManifestRule.PackageMissing, specifier: PACKAGE_FILE, fix: `add a ${PACKAGE_FILE} at the package root` };
  }
  const read = readJson(file);
  if (!read.ok) {
    return { ok: false, rule: ManifestRule.PackageJson, specifier: PACKAGE_FILE, fix: `fix the JSON in ${PACKAGE_FILE}: ${read.message}` };
  }
  if (typeof read.value !== "object" || read.value === null || Array.isArray(read.value)) {
    return { ok: false, rule: ManifestRule.PackageJson, specifier: PACKAGE_FILE, fix: `${PACKAGE_FILE} must be a JSON object` };
  }
  const pkg = read.value as JsonRecord;
  const name = pkg.name;
  const version = pkg.version;
  if (typeof name !== "string" || name.length === 0) {
    return { ok: false, rule: ManifestRule.PackageName, specifier: "name", fix: `"name" in ${PACKAGE_FILE} must be a non-empty string` };
  }
  if (typeof version !== "string" || version.length === 0) {
    return { ok: false, rule: ManifestRule.PackageVersion, specifier: "version", fix: `"version" in ${PACKAGE_FILE} must be a non-empty string` };
  }
  return { ok: true, name, version, deps: pkg, exports: pkg.exports };
}

function readManifest(root: string): ManifestRead {
  const file = join(root, MANIFEST_FILE);
  if (!existsSync(file)) {
    return { ok: false, errors: [] };
  }
  const read = readJson(file);
  if (!read.ok) {
    return { ok: false, errors: [{ code: "bad_json" as ManifestErrorCode, path: MANIFEST_FILE, message: read.message }] };
  }
  return parsePluginManifest(read.value);
}

/** Resolve one condition target ("./src/x.ts", "./x.js") out of an exports value. */
function conditionString(value: unknown, prefer: "types" | "runtime"): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const obj = value as JsonRecord;
  const order = prefer === "types" ? ["types", "default"] : ["default", "import", "require", "node", "browser"];
  for (const key of order) {
    const found = conditionString(obj[key], prefer);
    if (found !== undefined) {
      return found;
    }
  }
  if (prefer === "runtime") return undefined;
  for (const nested of Object.values(obj)) {
    const found = conditionString(nested, prefer);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

function exportsTable(exports: unknown): JsonRecord {
  return typeof exports === "object" && exports !== null && !Array.isArray(exports) ? (exports as JsonRecord) : {};
}

function namedExports(exports: unknown): string[] {
  return Object.keys(exportsTable(exports))
    .filter((key) => key.startsWith("./") && key !== "." && !key.includes("*") && !key.slice(2).includes("/"))
    .sort();
}

function fileExists(root: string, target: string | undefined): boolean {
  return target !== undefined && !target.split(String.fromCharCode(92)).join("/").split("/").includes("..") && existsSync(join(root, target));
}

function isWorkerExport(subpath: string): boolean {
  return /(?:^|\/)Worker$/.test(subpath);
}

/**
 * Every named public export must resolve. Mountable entry exports are validated by
 * `lintEntries` with entry-specific rules, so `skip` keeps them from being reported
 * twice. A `Worker` (or `*Worker`) export is a worker entrypoint.
 */
function lintExportTargets(root: string, exports: unknown, skip: ReadonlySet<string>, owner: string, out: Diagnostic[]): void {
  for (const subpath of namedExports(exports)) {
    if (skip.has(subpath)) {
      continue;
    }
    const target = exportsTable(exports)[subpath];
    const runtime = conditionString(target, "runtime");
    const types = conditionString(target, "types");
    const rule = isWorkerExport(subpath) ? ManifestRule.WorkerExportUnresolved : ManifestRule.EntryExportUnresolved;
    if (runtime === undefined) {
      out.push(diagnostic(rule, PACKAGE_FILE, subpath, owner, `give the export "${subpath}" a string target or a types/default condition`));
      continue;
    }
    if (runtime !== undefined && !fileExists(root, runtime)) {
      out.push(diagnostic(rule, PACKAGE_FILE, subpath, owner, `the runtime target "${runtime}" of "${subpath}" does not exist`));
    }
    if (types !== undefined && types !== runtime && !fileExists(root, types)) {
      out.push(diagnostic(rule, PACKAGE_FILE, subpath, owner, `the type target "${types}" of "${subpath}" does not exist`));
    }
  }
}

function lintDependencies(pkg: JsonRecord, owner: string, out: Diagnostic[]): void {
  for (const [kind, table] of dependencyTables(pkg)) {
    for (const [name, spec] of Object.entries(table)) {
      if (typeof spec === "string" && spec.startsWith("workspace:")) {
        out.push(diagnostic(ManifestRule.WorkspaceProtocol, PACKAGE_FILE, name, owner, `pin a real version for "${name}" instead of "${spec}"`));
      }
      // lintVendorSdk checks the contents and containment of this development artifact.
      if (kind === "devDependencies" && name === SDK_PACKAGE && spec === "file:./vendor/plugin-sdk") continue;
      if (typeof spec === "string" && /^(file:|link:|portal:|\.\.?[\/]|[\/]|[A-Za-z]:)/.test(spec.replaceAll(String.fromCharCode(92), "/"))) {
        out.push(diagnostic(ManifestRule.LinkedSibling, PACKAGE_FILE, name, owner, `replace the linked "${spec}" with a published version or a peer`));
      }
      if (kind === "dependencies" && name === SDK_PACKAGE) {
        out.push(diagnostic(ManifestRule.SdkDependency, PACKAGE_FILE, name, owner, `declare ${SDK_PACKAGE} as a peerDependency, not a dependency`));
      }
      if (kind === "dependencies" && name === CORDIS_PACKAGE) {
        out.push(diagnostic(ManifestRule.CordisDependency, PACKAGE_FILE, name, owner, `never bundle ${CORDIS_PACKAGE}: the host owns the one shared runtime`));
      }
    }
  }
}

/** Checks a declared SDK peer against the SDK version; an absent SDK is diagnosed, never replaced by the host version. */
function lintSdkPeer(pkg: JsonRecord, sdkVersion: string | undefined, owner: string, out: Diagnostic[]): void {
  const peers = pkg.peerDependencies;
  if (typeof peers !== "object" || peers === null || Array.isArray(peers)) {
    return;
  }
  const peer = (peers as JsonRecord)[SDK_PACKAGE];
  if (typeof peer !== "string") {
    return;
  }
  if (sdkVersion === undefined) {
    out.push(
      diagnostic(
        ManifestRule.SdkPeerIncompatible,
        PACKAGE_FILE,
        peer,
        owner,
        `no ${SDK_PACKAGE} package is available here to verify the peer "${peer}"; check it against the plugin SDK version`,
      ),
    );
    return;
  }
  let satisfied = false;
  try {
    satisfied = Bun.semver.satisfies(sdkVersion, peer);
  } catch {
    satisfied = false;
  }
  if (!satisfied) {
    out.push(
      diagnostic(
        ManifestRule.SdkPeerIncompatible,
        PACKAGE_FILE,
        peer,
        owner,
        `the ${SDK_PACKAGE} peer "${peer}" does not accept the SDK version ${sdkVersion}`,
      ),
    );
  }
}

function lintCapabilities(manifest: PluginManifest, owner: string, out: Diagnostic[]): void {
  const seen = new Set<string>();
  for (const wire of manifest.capabilities) {
    if (seen.has(wire)) {
      out.push(diagnostic(ManifestRule.CapabilityDuplicate, MANIFEST_FILE, wire, owner, `the capability "${wire}" is declared more than once`));
      continue;
    }
    seen.add(wire);
    const parsed = parseCapability(wire);
    if (!parsed.ok) {
      out.push(diagnostic(ManifestRule.CapabilityInvalid, MANIFEST_FILE, wire, owner, `invalid capability "${wire}": ${parsed.reason}`));
    }
  }
  const entries = manifest.entries;
  if (entries === undefined || Object.keys(entries).length === 0) {
    return;
  }
  const union = new Set<string>();
  for (const entry of Object.values(entries)) {
    for (const wire of entry.capabilities) {
      union.add(wire);
    }
  }
  const declared = new Set(manifest.capabilities);
  const missing = [...union].filter((wire) => !declared.has(wire)).sort();
  const extra = [...declared].filter((wire) => !union.has(wire)).sort();
  if (missing.length > 0 || extra.length > 0) {
    const detail = [...missing.map((wire) => `-${wire}`), ...extra.map((wire) => `+${wire}`)].join(", ") || "none";
    out.push(
      diagnostic(
        ManifestRule.CapabilityUnion,
        MANIFEST_FILE,
        detail,
        owner,
        "the union of the entries' capabilities must equal the top-level capabilities",
      ),
    );
  }
}

function lintHost(manifest: PluginManifest, hostVersion: string, owner: string, out: Diagnostic[]): void {
  if (manifest.minHostVersion !== undefined && !hostVersionSatisfies(hostVersion, manifest.minHostVersion)) {
    out.push(
      diagnostic(
        ManifestRule.HostTooOld,
        MANIFEST_FILE,
        manifest.minHostVersion,
        owner,
        `the host ${hostVersion} is older than the required ${manifest.minHostVersion}`,
      ),
    );
  }
  for (const [key, entry] of Object.entries(manifest.entries ?? {})) {
    if (entry.minHostVersion !== undefined && !hostVersionSatisfies(hostVersion, entry.minHostVersion)) {
      out.push(
        diagnostic(
          ManifestRule.HostTooOld,
          MANIFEST_FILE,
          key,
          owner,
          `the entry "${key}" needs host ${entry.minHostVersion} or newer, but the host is ${hostVersion}`,
        ),
      );
    }
  }
}

function lintIdentity(manifest: PluginManifest, name: string, version: string, owner: string, out: Diagnostic[]): void {
  const id = idFromPackageName(name);
  if (manifest.id !== id) {
    out.push(diagnostic(ManifestRule.IdentityId, MANIFEST_FILE, manifest.id, owner, `the manifest id must equal the package id "${id}"`));
  }
  if (manifest.version !== version) {
    out.push(diagnostic(ManifestRule.IdentityVersion, MANIFEST_FILE, manifest.version, owner, `the manifest version must equal the package version "${version}"`));
  }
}

function lintEntries(root: string, manifest: PluginManifest, exports: unknown, owner: string, out: Diagnostic[]): void {
  const entries = manifest.entries;
  const table = exportsTable(exports);
  const hasEntries = entries !== undefined && Object.keys(entries).length > 0;
  if (manifest.entry !== undefined && hasEntries) {
    out.push(diagnostic(ManifestRule.RoleMixed, MANIFEST_FILE, "entry", owner, 'declare either "entry" (single-entry) or "entries" (multi-entry), not both'));
  }
  if (hasEntries) {
    for (const key of Object.keys(entries!)) {
      const subpath = `./${key}`;
      const target = table[subpath];
      if (target === undefined) {
        out.push(diagnostic(ManifestRule.EntryExportMissing, MANIFEST_FILE, subpath, owner, `the entry "${key}" needs a public package export "${subpath}"`));
        continue;
      }
      const runtime = conditionString(target, "runtime");
      const types = conditionString(target, "types");
      if (runtime === undefined) {
        out.push(diagnostic(ManifestRule.EntryExportUnresolved, MANIFEST_FILE, subpath, owner, `give the export "${subpath}" a string target or a types/default condition`));
        continue;
      }
      if (runtime !== undefined && !fileExists(root, runtime)) {
        out.push(diagnostic(ManifestRule.EntryExportUnresolved, MANIFEST_FILE, subpath, owner, `the runtime target "${runtime}" of "${subpath}" does not exist`));
      }
      if (types !== undefined && types !== runtime && !fileExists(root, types)) {
        out.push(diagnostic(ManifestRule.EntryExportUnresolved, MANIFEST_FILE, subpath, owner, `the type target "${types}" of "${subpath}" does not exist`));
      }
    }
    return;
  }
  if (manifest.entry !== undefined && !fileExists(root, manifest.entry)) {
    out.push(diagnostic(ManifestRule.EntryUnresolved, MANIFEST_FILE, manifest.entry, owner, `the entry file "${manifest.entry}" does not exist`));
  }
}

function entryExportKeys(manifest: PluginManifest): ReadonlySet<string> {
  return new Set(Object.keys(manifest.entries ?? {}).map((key) => `./${key}`));
}

function mapManifestError(error: ManifestError, owner: string): Diagnostic {
  if (error.code === "bad_json") {
    return diagnostic(ManifestRule.ManifestJson, MANIFEST_FILE, "", owner, error.message);
  }
  if (error.code === "bad_capability") {
    return diagnostic(ManifestRule.CapabilityInvalid, MANIFEST_FILE, error.path, owner, error.message);
  }
  return diagnostic(ManifestRule.ManifestInvalid, MANIFEST_FILE, error.path, owner, error.message);
}

export function lintManifest(root: string, hostVersion: string, sdkVersion: string | undefined): Diagnostic[] {
  const out: Diagnostic[] = [];
  const pkg = readPackage(root);
  if (!pkg.ok) {
    out.push(diagnostic(pkg.rule, PACKAGE_FILE, pkg.specifier, "", pkg.fix));
    return out;
  }
  const owner = pkg.name;
  lintDependencies(pkg.deps, owner, out);
  lintSdkPeer(pkg.deps, sdkVersion, owner, out);

  const manifest = readManifest(root);
  if (!manifest.ok) {
    if (!existsSync(join(root, MANIFEST_FILE))) {
      // No plugin.json: a library-shaped package; the package.json checks above are the whole policy.
      lintExportTargets(root, pkg.exports, new Set<string>(), owner, out);
      return out;
    }
    for (const error of manifest.errors) {
      out.push(mapManifestError(error, owner));
    }
    return out;
  }

  lintIdentity(manifest.manifest, pkg.name, pkg.version, owner, out);
  lintHost(manifest.manifest, hostVersion, owner, out);
  lintCapabilities(manifest.manifest, owner, out);
  lintEntries(root, manifest.manifest, pkg.exports, owner, out);
  lintExportTargets(root, pkg.exports, entryExportKeys(manifest.manifest), owner, out);
  return out;
}
