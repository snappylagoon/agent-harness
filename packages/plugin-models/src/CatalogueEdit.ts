import {
  ModelCatalogueErrorCode,
  providerModelAddress,
  MODEL_LABS_FILE,
  MODEL_PROVIDERS_FILE,
  parseModelFiles,
  type ModelFiles,
  FLAT_LISTS,
  mergeUserLayer,
  normalise,
  userRowsOf,
  type FlatCatalogue,
  type FlatList,
  type FlatRow,
  resolve,
  type UserFields,
} from "@agent-harness/core";
import { existsSync, readFileSync } from "node:fs";

import type { ModelsFiles } from "./ModelsFiles";

/**
 * Reading and editing the model catalogue's user layer (`models.user.yaml`, docs/MODELS.md, docs/specs/MODELS_EDITING_PLAN.md): the one place the host's
 * `model_catalogue.read` and `model_catalogue.apply` and the agent's `model_catalogue` and `model_edit` tools share. An edit is built in memory (the user
 * file's rows with the ops applied, laid over the shipped files) and run through the real parser before anything is written, so a refused row writes nothing.
 */

export type CatalogueKind = "lab" | "model" | "provider" | "link";
export type CatalogueOpKind = "upsert" | "unset" | "hide" | "reset";
export type CatalogueOrigin = "shipped" | "user" | "patched";
export type CatalogueLayer = "model" | "provider_default" | "link" | "user";

export type CatalogueRow = {
  readonly kind: CatalogueKind;
  readonly id: string;
  /** The merged fields, snake_case as in the files (the id is the row's own field). */
  readonly fields: Readonly<Record<string, unknown>>;
  readonly origin: CatalogueOrigin;
  readonly hidden: boolean;
  readonly enabled: boolean;
  /** Why the row cannot be used (it stays listed), or null. */
  readonly refused: string | null;
  /** Links only: the layer each field path's value comes from. */
  readonly inherited?: Readonly<Record<string, CatalogueLayer>>;
};

export type CatalogueRows = { readonly labs: CatalogueRow[]; readonly models: CatalogueRow[]; readonly providers: CatalogueRow[]; readonly links: CatalogueRow[] };

export type CatalogueOp = {
  readonly kind: CatalogueKind;
  readonly op: CatalogueOpKind;
  readonly id: string;
  readonly patch?: Readonly<Record<string, unknown>> | undefined;
};

export type CatalogueFilter = { readonly kind?: CatalogueKind | undefined; readonly id?: string | undefined };

/** A refusal of the catalogue's read, edit or test: `code` is a `ModelCatalogueErrorCode`; the message names each row. */
export class CatalogueError extends Error {
  constructor(
    readonly code: (typeof ModelCatalogueErrorCode)[keyof typeof ModelCatalogueErrorCode],
    message: string,
  ) {
    super(message);
    this.name = "CatalogueError";
  }
}

const LIST_OF: Readonly<Record<CatalogueKind, FlatList>> = { lab: "labs", model: "models", provider: "providers", link: "links" };
const KIND_OF: Readonly<Record<FlatList, CatalogueKind>> = { labs: "lab", models: "model", providers: "provider", links: "link" };

type FileText = { readonly text: string; readonly source: string };
type Texts = { readonly labs: FileText; readonly providers: FileText; readonly user: FileText };

const unavailable = (): never => {
  throw new CatalogueError(ModelCatalogueErrorCode.NotConfigured, "this host keeps no user layer of the model catalogue (no models.user.yaml is configured)");
};

function yamlOf(text: string, source: string): unknown {
  try {
    return Bun.YAML.parse(text) ?? {};
  } catch (error) {
    throw new CatalogueError(ModelCatalogueErrorCode.Invalid, `${source} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The texts of the files as they are on disk now (`userText` stands in for the user file when an edit is being checked). */
function textsOf(files: ModelsFiles, userText?: string): Texts {
  const current = files.current();
  const userPath = files.userPath ?? unavailable();
  const shipped = (path: string | null, empty: string, name: string): FileText => ({ text: path === null ? empty : readFileSync(path, "utf8"), source: path ?? name });
  return {
    labs: shipped(current.labsPath, "labs: []", MODEL_LABS_FILE),
    providers: shipped(current.providersPath, "providers: []", MODEL_PROVIDERS_FILE),
    user: { text: userText ?? (existsSync(userPath) ? readFileSync(userPath, "utf8") : ""), source: userPath },
  };
}

// ── key-looking values ─────────────────────────────────────────────────────────

const KEY_SHAPES: readonly RegExp[] = [
  /^sk-[A-Za-z0-9_-]{16,}/,
  /^(AKIA|ASIA)[A-Z0-9]{16}/,
  /^(ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{16,}/,
  /^xox[abprs]-[A-Za-z0-9-]{10,}/,
  /^AIza[0-9A-Za-z_-]{30,}/,
  /^[0-9a-f]{32,}$/i,
];

/** Whether a string looks like an API key or token (a prefix such as `sk-` or `AKIA`, a long hex string, a long base64 token that mixes letters and digits). */
export function looksLikeKey(value: string): boolean {
  if (KEY_SHAPES.some((shape) => shape.test(value))) {
    return true;
  }
  return /^[A-Za-z0-9+/=_]{40,}$/.test(value) && /[a-z]/.test(value) && /[A-Z]/.test(value) && /\d/.test(value);
}

function keysIn(value: unknown, path: string, found: string[]): void {
  if (typeof value === "string") {
    if (looksLikeKey(value)) {
      found.push(path);
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => keysIn(item, `${path}[${index}]`, found));
  } else if (value !== null && typeof value === "object") {
    for (const [name, item] of Object.entries(value)) {
      keysIn(item, path === "" ? name : `${path}.${name}`, found);
    }
  }
}

/** The ops' patches that hold a key-looking value, one message per field (the value is never echoed). */
export function keyRefusals(ops: readonly CatalogueOp[]): string[] {
  const refusals: string[] = [];
  for (const op of ops) {
    const found: string[] = [];
    keysIn(op.patch ?? {}, "", found);
    for (const path of found) {
      refusals.push(`${op.kind} '${op.id}': ${path} looks like a key; the catalogue keeps only the name of a secret (credential_ref: secret:env:NAME), never the key`);
    }
  }
  return refusals;
}

// ── reading ────────────────────────────────────────────────────────────────────

type Analysis = {
  readonly rows: CatalogueRows;
  /** The text of the user layer the rows come from. */
  readonly parsed: ModelFiles | null;
};

function plainOf(row: FlatRow): Record<string, unknown> {
  const { id: _id, hidden: _hidden, ...rest } = row;
  return rest;
}

function analyse(texts: Texts): Analysis {
  const shipped: FlatCatalogue = normalise(yamlOf(texts.labs.text, texts.labs.source), yamlOf(texts.providers.text, texts.providers.source));
  const userRows = userRowsOf(texts.user.text.trim() === "" ? {} : yamlOf(texts.user.text, texts.user.source), texts.user.source);
  const merged = mergeUserLayer(shipped, userRows, texts.user.source);
  let parsed: ModelFiles | null = null;
  let failure: string | null = null;
  try {
    parsed = parseModelFiles(texts.labs, texts.providers, texts.user);
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  const rows: CatalogueRows = { labs: [], models: [], providers: [], links: [] };
  for (const list of FLAT_LISTS) {
    const shippedById = new Map(shipped[list].map((row) => [String(row["id"]), row]));
    const visible = new Set(merged.catalogue[list].map((row) => String(row["id"])));
    const entries: [FlatRow, boolean][] = [
      ...merged.catalogue[list].map((row): [FlatRow, boolean] => [row, false]),
      ...shipped[list].filter((row) => !visible.has(String(row["id"]))).map((row): [FlatRow, boolean] => [row, true]),
    ];
    for (const [row, hidden] of entries) {
      const id = String(row["id"]);
      const origin: CatalogueOrigin = merged.patched[list].has(id) || hidden ? "patched" : shippedById.has(id) ? "shipped" : "user";
      const refused = failure !== null && failure.includes(id) ? failure : null;
      rows[list].push({ kind: KIND_OF[list], id, fields: plainOf(row), origin, hidden, enabled: row["enabled"] !== false, refused });
    }
  }
  if (parsed !== null) {
    for (const link of [...rows.links]) {
      if (link.hidden) {
        continue;
      }
      const { refused, inherited } = linkProvenance(parsed, link.id, merged.patched);
      rows.links[rows.links.indexOf(link)] = { ...link, refused, ...(inherited === undefined ? {} : { inherited }) };
    }
  }
  return { rows, parsed };
}

/** Resolve one link (also a disabled one) to learn why it is refused, and where each of its fields comes from. */
function linkProvenance(
  files: ModelFiles,
  address: string,
  patched: ReturnType<typeof mergeUserLayer>["patched"],
): { refused: string | null; inherited?: Record<string, CatalogueLayer> } {
  const link = files.providerModels.find((candidate) => providerModelAddress(candidate) === address);
  const provider = link === undefined ? undefined : files.providers.find((candidate) => candidate.id === link.providerId);
  if (link === undefined || provider === undefined) {
    return { refused: null };
  }
  const card = link.labModelId === undefined ? undefined : files.labModels.find((candidate) => candidate.id === link.labModelId);
  const userFields: UserFields = {
    ...(link.labModelId !== undefined && patched.models.has(link.labModelId) ? { model: patched.models.get(link.labModelId)! } : {}),
    ...(patched.providers.has(provider.id) ? { provider: patched.providers.get(provider.id)! } : {}),
    ...(patched.links.has(address) ? { link: patched.links.get(address)! } : {}),
  };
  try {
    const resolved = resolve(provider, link, card ?? null, undefined, userFields);
    return { refused: null, ...(resolved.sources === undefined ? {} : { inherited: { ...resolved.sources } }) };
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The catalogue's rows with the merged fields, where each comes from, and why a row is refused: disabled, hidden and broken rows included, unlike `models.list`.
 * `filter.kind` and `filter.id` narrow them. Throws `models_not_configured` when the host keeps no user file.
 */
export function readRows(files: ModelsFiles, filter: CatalogueFilter = {}): CatalogueRows {
  const { rows } = analyse(textsOf(files));
  return filtered(rows, filter);
}

function filtered(rows: CatalogueRows, filter: CatalogueFilter): CatalogueRows {
  const keep = (list: FlatList): CatalogueRow[] =>
    rows[list].filter((row) => (filter.kind === undefined || row.kind === filter.kind) && (filter.id === undefined || row.id === filter.id));
  return { labs: keep("labs"), models: keep("models"), providers: keep("providers"), links: keep("links") };
}

// ── editing ────────────────────────────────────────────────────────────────────

const isPlain = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

function mergeInto(base: unknown, patch: unknown): unknown {
  if (!isPlain(base) || !isPlain(patch)) {
    return patch;
  }
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    merged[key] = mergeInto(base[key], value);
  }
  return merged;
}

/** The user file's rows with `ops` applied. A `model_invalid` for an op that names nothing it could act on. */
function withOps(rows: Record<FlatList, FlatRow[]>, shipped: FlatCatalogue, ops: readonly CatalogueOp[]): void {
  const problems: string[] = [];
  for (const op of ops) {
    const list = LIST_OF[op.kind];
    const at = rows[list].findIndex((row) => row["id"] === op.id);
    const ships = shipped[list].some((row) => row["id"] === op.id);
    const where = `${op.kind} '${op.id}'`;
    switch (op.op) {
      case "upsert": {
        const { id: _id, ...patch } = op.patch ?? {};
        const row: FlatRow = at < 0 ? { id: op.id } : { ...rows[list][at]! };
        if (patch["hidden"] === undefined) {
          delete row["hidden"];
        }
        for (const [key, value] of Object.entries(patch)) {
          row[key] = value === null ? null : mergeInto(row[key], value);
        }
        rows[list][at < 0 ? rows[list].length : at] = row;
        break;
      }
      case "unset": {
        const keys = Object.keys(op.patch ?? {}).filter((key) => key !== "id");
        if (keys.length === 0) {
          problems.push(`${where}: unset names no field (give them as the keys of patch)`);
        } else if (at < 0 && !ships) {
          problems.push(`${where}: there is no such row to clear fields of`);
        } else {
          const row: FlatRow = at < 0 ? { id: op.id } : { ...rows[list][at]! };
          for (const key of keys) {
            if (ships) {
              row[key] = null;
            } else {
              delete row[key];
            }
          }
          rows[list][at < 0 ? rows[list].length : at] = row;
        }
        break;
      }
      case "hide":
        if (ships) {
          rows[list][at < 0 ? rows[list].length : at] = { id: op.id, hidden: true };
        } else if (at >= 0) {
          rows[list].splice(at, 1);
        } else {
          problems.push(`${where}: there is no such row to hide`);
        }
        break;
      case "reset":
        if (at >= 0) {
          rows[list].splice(at, 1);
        }
        break;
    }
  }
  if (problems.length > 0) {
    throw new CatalogueError(ModelCatalogueErrorCode.Invalid, problems.join("\n"));
  }
}

/**
 * Apply `ops` to the user layer, all or none. The user file's rows with the ops applied go through the real parser together with the shipped files; a row that
 * does not parse, does not resolve, or holds a key-looking value throws `model_invalid` (one message per row) and writes nothing. Otherwise the file is written
 * atomically, the files are read again (so `models.list` shows it at once), and the touched rows are returned as `readRows` gives them (a row that is gone, a
 * deleted user row, is not).
 */
export function applyOps(files: ModelsFiles, ops: readonly CatalogueOp[]): CatalogueRows {
  const keys = keyRefusals(ops);
  if (keys.length > 0) {
    throw new CatalogueError(ModelCatalogueErrorCode.Invalid, keys.join("\n"));
  }
  const before = textsOf(files);
  const shipped = normalise(yamlOf(before.labs.text, before.labs.source), yamlOf(before.providers.text, before.providers.source));
  const current = userRowsOf(before.user.text.trim() === "" ? {} : yamlOf(before.user.text, before.user.source), before.user.source);
  const rows: Record<FlatList, FlatRow[]> = { labs: [...current.labs], models: [...current.models], providers: [...current.providers], links: [...current.links] };
  withOps(rows, shipped, ops);
  const body = Object.fromEntries(FLAT_LISTS.filter((list) => rows[list].length > 0).map((list) => [list, rows[list]]));
  const text = Bun.YAML.stringify(body, null, 2);
  const after: Texts = { ...before, user: { text, source: before.user.source } };
  let result: Analysis;
  try {
    result = analyse(after);
  } catch (error) {
    throw error instanceof CatalogueError ? error : new CatalogueError(ModelCatalogueErrorCode.Invalid, error instanceof Error ? error.message : String(error));
  }
  const touched = (row: CatalogueRow): boolean => ops.some((op) => op.kind === row.kind && op.id === row.id);
  const all = [...result.rows.labs, ...result.rows.models, ...result.rows.providers, ...result.rows.links];
  if (result.parsed === null) {
    // the whole set does not parse: the parser's message names the file and the row
    const failure = (() => {
      try {
        parseModelFiles(after.labs, after.providers, after.user);
        return "the catalogue does not parse";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    })();
    throw new CatalogueError(ModelCatalogueErrorCode.Invalid, failure);
  }
  const refused = all.filter((row) => touched(row) && row.refused !== null && !row.hidden);
  if (refused.length > 0) {
    throw new CatalogueError(ModelCatalogueErrorCode.Invalid, refused.map((row) => `${row.kind} '${row.id}': ${row.refused}`).join("\n"));
  }
  files.write(text);
  files.refresh();
  return filteredBy(result.rows, touched);
}

function filteredBy(rows: CatalogueRows, keep: (row: CatalogueRow) => boolean): CatalogueRows {
  return { labs: rows.labs.filter(keep), models: rows.models.filter(keep), providers: rows.providers.filter(keep), links: rows.links.filter(keep) };
}

/** The rows as one list, labs first. */
export function flatRows(rows: CatalogueRows): CatalogueRow[] {
  return [...rows.labs, ...rows.models, ...rows.providers, ...rows.links];
}
