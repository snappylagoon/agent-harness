import { existsSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";

import { parseCapability } from "./Capabilities";

export const PluginCategory = {
  Browser: "browser",
  Computer: "computer",
  Voice: "voice",
  Review: "review",
  Data: "data",
  Models: "models",
  Integration: "integration",
  Other: "other",
} as const;
export type PluginCategory = (typeof PluginCategory)[keyof typeof PluginCategory];

export const MANIFEST_FILE = "plugin.json";
export const PACKAGE_FILE = "package.json";
export const DESCRIPTION_MAX = 120;

export type PluginEntry = {
  readonly name: string;
  readonly capabilities: readonly string[];
  readonly minHostVersion?: string;
};

export type PluginManifest = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly version: string;
  readonly minHostVersion?: string;
  readonly author?: string;
  readonly repo?: string;
  readonly homepage?: string;
  readonly category: PluginCategory;
  readonly experimental: boolean;
  readonly capabilities: readonly string[];
  readonly entry?: string;
  readonly entries?: Readonly<Record<string, PluginEntry>>;
};

export const ManifestErrorCode = {
  NotObject: "not_object",
  MissingField: "missing_field",
  WrongType: "wrong_type",
  BadId: "bad_id",
  DescriptionTooLong: "description_too_long",
  BadCategory: "bad_category",
  BadCapability: "bad_capability",
  BadRepo: "bad_repo",
  BadEntry: "bad_entry",
  UnknownField: "unknown_field",
  BadJson: "bad_json",
  Unreadable: "unreadable",
} as const;
export type ManifestErrorCode = (typeof ManifestErrorCode)[keyof typeof ManifestErrorCode];

export type ManifestError = { readonly code: ManifestErrorCode; readonly path: string; readonly message: string };
export type ManifestParse = { readonly ok: true; readonly manifest: PluginManifest } | { readonly ok: false; readonly errors: readonly ManifestError[] };

const ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const REPO_PATTERN = /^github:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const CATEGORIES: ReadonlySet<string> = new Set(Object.values(PluginCategory));
const KNOWN_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "title",
  "description",
  "version",
  "min_host_version",
  "author",
  "repo",
  "homepage",
  "category",
  "experimental",
  "capabilities",
  "entry",
  "entries",
]);
const REQUIRED_FIELDS = ["id", "title", "description", "version"] as const;
const OPTIONAL_STRINGS = ["min_host_version", "author", "repo", "homepage", "entry"] as const;
const ENTRY_FIELDS: ReadonlySet<string> = new Set(["name", "capabilities", "min_host_version"]);

const err = (code: ManifestErrorCode, path: string, message: string): ManifestError => ({ code, path, message });

function parseEntry(key: string, raw: unknown, errors: ManifestError[]): PluginEntry | undefined {
  const path = `entries.${key}`;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    errors.push(err(ManifestErrorCode.BadEntry, path, `the entry "${key}" must be an object`));
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  for (const field of Object.keys(obj)) {
    if (!ENTRY_FIELDS.has(field)) {
      errors.push(err(ManifestErrorCode.UnknownField, `${path}.${field}`, `unknown field "${field}"`));
    }
  }
  const name = obj["name"];
  if (name === undefined) {
    errors.push(err(ManifestErrorCode.MissingField, `${path}.name`, '"name" is required'));
  } else if (typeof name !== "string" || name.length === 0) {
    errors.push(err(ManifestErrorCode.WrongType, `${path}.name`, '"name" must be a non-empty string'));
  } else if (!/^[a-z0-9][a-zA-Z0-9]*(?:[-_][a-z0-9]+)*$/.test(name)) {
    errors.push(err(ManifestErrorCode.BadId, `${path}.name`, "use lower camel case or lowercase words separated by hyphens or underscores"));
  }
  const minHostVersion = obj["min_host_version"];
  if (minHostVersion !== undefined && (typeof minHostVersion !== "string" || minHostVersion.length === 0)) {
    errors.push(err(ManifestErrorCode.WrongType, `${path}.min_host_version`, '"min_host_version" must be a non-empty string'));
  }
  const capabilities: string[] = [];
  const rawCapabilities = obj["capabilities"];
  if (rawCapabilities !== undefined) {
    if (!Array.isArray(rawCapabilities)) {
      errors.push(err(ManifestErrorCode.WrongType, `${path}.capabilities`, '"capabilities" must be an array of strings'));
    } else {
      rawCapabilities.forEach((entry: unknown, index) => {
        const capPath = `${path}.capabilities[${index}]`;
        if (typeof entry !== "string") {
          errors.push(err(ManifestErrorCode.WrongType, capPath, "a capability must be a string"));
          return;
        }
        const parsed = parseCapability(entry);
        if (!parsed.ok) {
          errors.push(err(ManifestErrorCode.BadCapability, capPath, parsed.reason));
          return;
        }
        capabilities.push(entry);
      });
    }
  }
  return {
    name: name as string,
    capabilities,
    ...(minHostVersion === undefined ? {} : { minHostVersion: minHostVersion as string }),
  };
}

export function parsePluginManifest(raw: unknown): ManifestParse {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: [err(ManifestErrorCode.NotObject, "", "the manifest must be a JSON object")] };
  }
  const obj = raw as Record<string, unknown>;
  const errors: ManifestError[] = [];
  for (const key of Object.keys(obj)) {
    if (!KNOWN_FIELDS.has(key)) {
      errors.push(err(ManifestErrorCode.UnknownField, key, `unknown field "${key}"`));
    }
  }
  const strings: Record<string, string | undefined> = {};
  const readString = (key: string, required: boolean): void => {
    const value = obj[key];
    if (value === undefined) {
      if (required) {
        errors.push(err(ManifestErrorCode.MissingField, key, `"${key}" is required`));
      }
      return;
    }
    if (typeof value !== "string" || value.length === 0) {
      errors.push(err(ManifestErrorCode.WrongType, key, `"${key}" must be a non-empty string`));
      return;
    }
    strings[key] = value;
  };
  for (const key of REQUIRED_FIELDS) {
    readString(key, true);
  }
  for (const key of OPTIONAL_STRINGS) {
    readString(key, false);
  }
  if (strings.id !== undefined && !ID_PATTERN.test(strings.id)) {
    errors.push(err(ManifestErrorCode.BadId, "id", "the id must be kebab-case"));
  }
  if (strings.description !== undefined && strings.description.length > DESCRIPTION_MAX) {
    errors.push(err(ManifestErrorCode.DescriptionTooLong, "description", `the description is at most ${DESCRIPTION_MAX} characters`));
  }
  if (strings.repo !== undefined && !REPO_PATTERN.test(strings.repo)) {
    errors.push(err(ManifestErrorCode.BadRepo, "repo", 'the repo must look like "github:owner/repo"'));
  }
  let category: PluginCategory = PluginCategory.Other;
  if (obj.category !== undefined) {
    if (typeof obj.category !== "string") {
      errors.push(err(ManifestErrorCode.WrongType, "category", '"category" must be a string'));
    } else if (!CATEGORIES.has(obj.category)) {
      errors.push(err(ManifestErrorCode.BadCategory, "category", `unknown category "${obj.category}"`));
    } else {
      category = obj.category as PluginCategory;
    }
  }
  let experimental = false;
  if (obj.experimental !== undefined) {
    if (typeof obj.experimental === "boolean") {
      experimental = obj.experimental;
    } else {
      errors.push(err(ManifestErrorCode.WrongType, "experimental", '"experimental" must be a boolean'));
    }
  }
  const capabilities: string[] = [];
  if (obj.capabilities !== undefined) {
    if (!Array.isArray(obj.capabilities)) {
      errors.push(err(ManifestErrorCode.WrongType, "capabilities", '"capabilities" must be an array of strings'));
    } else {
      obj.capabilities.forEach((entry: unknown, index) => {
        const path = `capabilities[${index}]`;
        if (typeof entry !== "string") {
          errors.push(err(ManifestErrorCode.WrongType, path, "a capability must be a string"));
          return;
        }
        const parsed = parseCapability(entry);
        if (!parsed.ok) {
          errors.push(err(ManifestErrorCode.BadCapability, path, parsed.reason));
          return;
        }
        capabilities.push(entry);
      });
    }
  }
  const entries: Record<string, PluginEntry> = {};
  if (obj.entries !== undefined) {
    if (typeof obj.entries !== "object" || obj.entries === null || Array.isArray(obj.entries)) {
      errors.push(err(ManifestErrorCode.BadEntry, "entries", '"entries" must be an object of entries'));
    } else {
      for (const [key, value] of Object.entries(obj.entries)) {
        if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(key)) {
          errors.push(err(ManifestErrorCode.BadEntry, "entries", "invalid entry name"));
          continue;
        }
        const entry = parseEntry(key, value, errors);
        if (entry !== undefined) {
          entries[key] = entry;
        }
      }
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    manifest: {
      id: strings.id as string,
      title: strings.title as string,
      description: strings.description as string,
      version: strings.version as string,
      ...(strings.min_host_version === undefined ? {} : { minHostVersion: strings.min_host_version }),
      ...(strings.author === undefined ? {} : { author: strings.author }),
      ...(strings.repo === undefined ? {} : { repo: strings.repo }),
      ...(strings.homepage === undefined ? {} : { homepage: strings.homepage }),
      category,
      experimental,
      capabilities,
      ...(strings.entry === undefined ? {} : { entry: strings.entry }),
      ...(Object.keys(entries).length === 0 ? {} : { entries }),
    },
  };
}

export const ManifestSource = { PluginJson: "plugin_json", PackageJson: "package_json" } as const;
export type ManifestSource = (typeof ManifestSource)[keyof typeof ManifestSource];

export type ManifestLoad =
  | { readonly ok: true; readonly manifest: PluginManifest; readonly source: ManifestSource }
  | { readonly ok: false; readonly errors: readonly ManifestError[] };

export function idFromPackageName(name: string): string {
  const bare = name.replace(/^@[^/]+\//, "");
  return bare.startsWith("plugin-") && bare.length > "plugin-".length ? bare.slice("plugin-".length) : bare;
}

function titleFromId(id: string): string {
  const words = id.split("-").filter((word) => word.length > 0);
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

function clip(text: string): string {
  return text.length <= DESCRIPTION_MAX ? text : `${text.slice(0, DESCRIPTION_MAX - 1).trimEnd()}…`;
}

function readJson(file: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: ManifestError } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    return { ok: false, error: err(ManifestErrorCode.Unreadable, file, error instanceof Error ? error.message : String(error)) };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    return { ok: false, error: err(ManifestErrorCode.BadJson, file, error instanceof Error ? error.message : String(error)) };
  }
}

export function loadPluginManifest(folder: string): ManifestLoad {
  const manifestFile = join(folder, MANIFEST_FILE);
  if (existsSync(manifestFile)) {
    const read = readJson(manifestFile);
    if (!read.ok) {
      return { ok: false, errors: [read.error] };
    }
    const parsed = parsePluginManifest(read.value);
    return parsed.ok ? { ok: true, manifest: parsed.manifest, source: ManifestSource.PluginJson } : parsed;
  }
  const packageFile = join(folder, PACKAGE_FILE);
  if (!existsSync(packageFile)) {
    return { ok: false, errors: [err(ManifestErrorCode.Unreadable, folder, `no ${MANIFEST_FILE} or ${PACKAGE_FILE} in the folder`)] };
  }
  const read = readJson(packageFile);
  if (!read.ok) {
    return { ok: false, errors: [read.error] };
  }
  const pkg = read.value;
  if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg)) {
    return { ok: false, errors: [err(ManifestErrorCode.NotObject, packageFile, "package.json must be a JSON object")] };
  }
  const { name, description, version } = pkg as Record<string, unknown>;
  const errors: ManifestError[] = [];
  for (const [key, value] of [["name", name], ["version", version]] as const) {
    if (typeof value !== "string" || value.length === 0) {
      errors.push(err(ManifestErrorCode.MissingField, key, `package.json "${key}" must be a non-empty string`));
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  const id = idFromPackageName(name as string);
  if (!ID_PATTERN.test(id)) {
    return { ok: false, errors: [err(ManifestErrorCode.BadId, "name", `"${id}" is not a kebab-case id`)] };
  }
  const text = typeof description === "string" && description.length > 0 ? clip(description) : titleFromId(id);
  return {
    ok: true,
    source: ManifestSource.PackageJson,
    manifest: { id, title: titleFromId(id), description: text, version: version as string, category: PluginCategory.Other, experimental: false, capabilities: [] },
  };
}

export function manifestFolderOf(modulePath: string): string | undefined {
  let current = dirname(modulePath);
  for (;;) {
    if (current.split(sep).pop() === "node_modules") {
      return undefined;
    }
    if (existsSync(join(current, PACKAGE_FILE))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

export const ManifestMismatchCode = { IdMismatch: "id_mismatch", CapabilitiesMismatch: "capabilities_mismatch" } as const;
export type ManifestMismatchCode = (typeof ManifestMismatchCode)[keyof typeof ManifestMismatchCode];

export type ManifestMismatch =
  | { readonly code: typeof ManifestMismatchCode.IdMismatch; readonly manifestId: string; readonly codeName: string }
  | { readonly code: typeof ManifestMismatchCode.CapabilitiesMismatch; readonly missing: readonly string[]; readonly extra: readonly string[] };

export function checkManifestAgainstCode(manifest: PluginManifest, code: { readonly name: string; readonly capabilities?: readonly string[] }): ManifestMismatch[] {
  const out: ManifestMismatch[] = [];
  if (manifest.id !== code.name) {
    out.push({ code: ManifestMismatchCode.IdMismatch, manifestId: manifest.id, codeName: code.name });
  }
  const declared = new Set(manifest.capabilities);
  const coded = new Set(code.capabilities ?? []);
  const missing = [...coded].filter((wire) => !declared.has(wire)).sort();
  const extra = [...declared].filter((wire) => !coded.has(wire)).sort();
  if (missing.length > 0 || extra.length > 0) {
    out.push({ code: ManifestMismatchCode.CapabilitiesMismatch, missing, extra });
  }
  return out;
}

type VersionTriple = readonly [major: number, minor: number, patch: number];

function parseVersionTriple(text: string): VersionTriple | null {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(text);
  if (match === null) {
    return null;
  }
  const parts: VersionTriple = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function compareVersionTriples(a: VersionTriple, b: VersionTriple): number {
  for (let index = 0; index < 3; index++) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0);
    if (delta !== 0) {
      return delta;
    }
  }
  return 0;
}

export function hostVersionSatisfies(hostVersion: string, minHostVersion: string): boolean {
  const host = parseVersionTriple(hostVersion);
  const min = parseVersionTriple(minHostVersion);
  if (host === null || min === null) {
    return false;
  }
  return compareVersionTriples(host, min) >= 0;
}

export const EntrySelectionCode = { UnknownEntry: "unknown_entry", HostTooOld: "host_too_old" } as const;
export type EntrySelectionCode = (typeof EntrySelectionCode)[keyof typeof EntrySelectionCode];

export type EntrySelection =
  | { readonly ok: true; readonly name: string; readonly capabilities: readonly string[]; readonly minHostVersion?: string }
  | { readonly ok: false; readonly code: EntrySelectionCode; readonly message: string };

export function selectPluginEntry(manifest: PluginManifest, entry: string, hostVersion: string): EntrySelection {
  const selected: PluginEntry | undefined =
    manifest.entries === undefined
      ? entry === manifest.id
        ? { name: manifest.id, capabilities: manifest.capabilities, ...(manifest.minHostVersion === undefined ? {} : { minHostVersion: manifest.minHostVersion }) }
        : undefined
      : Object.hasOwn(manifest.entries, entry) ? manifest.entries[entry] : undefined;
  if (selected === undefined) {
    return { ok: false, code: EntrySelectionCode.UnknownEntry, message: `the plugin has no entry named "${entry}"` };
  }
  let minimum = manifest.minHostVersion;
  for (const required of new Set([minimum, selected.minHostVersion])) {
    if (required === undefined) continue;
    if (hostVersionSatisfies(hostVersion, required)) {
      if (!minimum || hostVersionSatisfies(required, minimum)) minimum = required;
      continue;
    }
    return {
      ok: false,
      code: EntrySelectionCode.HostTooOld,
      message: `the entry "${entry}" needs host ${required} or newer, but the host is ${hostVersion}`,
    };
  }
  return { ok: true, name: selected.name, capabilities: selected.capabilities, ...(minimum === undefined ? {} : { minHostVersion: minimum }) };
}
