import { existsSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";

import { parseCapability } from "./Capabilities";

/** The category of a plugin, as shown in the plugin list. */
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

/** A plugin manifest. On the wire (`plugin.json`) `minHostVersion` is `min_host_version`. */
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
]);
const REQUIRED_FIELDS = ["id", "title", "description", "version"] as const;
const OPTIONAL_STRINGS = ["min_host_version", "author", "repo", "homepage", "entry"] as const;

const err = (code: ManifestErrorCode, path: string, message: string): ManifestError => ({ code, path, message });

/** Parse the snake_case `plugin.json` shape. Strict: an unknown key is an error. All errors are returned together. */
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
    },
  };
}

export const ManifestSource = { PluginJson: "plugin_json", PackageJson: "package_json" } as const;
export type ManifestSource = (typeof ManifestSource)[keyof typeof ManifestSource];

export type ManifestLoad =
  | { readonly ok: true; readonly manifest: PluginManifest; readonly source: ManifestSource }
  | { readonly ok: false; readonly errors: readonly ManifestError[] };

/** `@scope/plugin-clock` and `@scope/clock` give `clock`; an unscoped `plugin-clock` gives `clock`. */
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

/** Read `<folder>/plugin.json`; without it, fall back to `<folder>/package.json` (category `other`, description clipped to 120). */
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

/** Walk up from a resolved source file to the folder that holds `package.json`; never enter or cross a `node_modules` boundary. */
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

/** Compare a manifest with what `definePlugin` declares. `missing` is in the code but not the manifest; `extra` is in the manifest only. */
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
