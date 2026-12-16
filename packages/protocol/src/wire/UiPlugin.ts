import { z } from "zod";

import { Scope } from "../Scopes";
import { PluginOriginWire } from "./PluginOrigin";
import { UI_LIMITS, uiEntryProblems, uiSchemaProblems } from "./Ui";

// UI plugins (docs/specs/UI_PLUGINS_PLAN.md, 4.1, 6.2, 6.4, 7.1): a folder `<ui-plugins>/<plugin_id>/` with a `ui.plugin.json` manifest, installed with a
// person's approval. This file is the one home of the tool names, the manifest, the compatibility gate and the result shapes the tools, the host
// methods (`ui.plugins.*`), the CLI and the app share.

const str = z.string();

/**
 * The two tools the agent authors a plugin with (the names are the wire strings; `mcpToolName` of the kernel is not involved, they are builtin tools).
 * `ui_plugin_read` reads and asks no one; `ui_plugin_write` changes something and a person approves every call. Each takes an `op`.
 */
export const UI_PLUGIN_TOOLS = {
  read: "ui_plugin_read",
  write: "ui_plugin_write",
} as const;
export type UiPluginTool = (typeof UI_PLUGIN_TOOLS)[keyof typeof UI_PLUGIN_TOOLS];

/** The `op` values of `ui_plugin_read`. */
export const UiPluginReadOp = { Docs: "docs", List: "list", Validate: "validate" } as const;
export type UiPluginReadOp = (typeof UiPluginReadOp)[keyof typeof UiPluginReadOp];
export const UI_PLUGIN_READ_OPS = Object.values(UiPluginReadOp) as [UiPluginReadOp, ...UiPluginReadOp[]];

/** The `op` values of `ui_plugin_write`. */
export const UiPluginWriteOp = { Scaffold: "scaffold", Install: "install", Disable: "disable", Restore: "restore", Preview: "preview" } as const;
export type UiPluginWriteOp = (typeof UiPluginWriteOp)[keyof typeof UiPluginWriteOp];
export const UI_PLUGIN_WRITE_OPS = Object.values(UiPluginWriteOp) as [UiPluginWriteOp, ...UiPluginWriteOp[]];

/** The statuses of an installed plugin. The host owns them (a `.status` file in the plugin folder). */
export const UiPluginStatus = { Preview: "preview", Active: "active", Disabled: "disabled", Failed: "failed" } as const;
export type UiPluginStatus = (typeof UiPluginStatus)[keyof typeof UiPluginStatus];
export const UI_PLUGIN_STATUSES = Object.values(UiPluginStatus) as [UiPluginStatus, ...UiPluginStatus[]];
export const UiPluginStatusWire = z.enum(UI_PLUGIN_STATUSES);
/** The statuses an install may ask for. */
export const UiPluginInstallStatusWire = z.enum([UiPluginStatus.Preview, UiPluginStatus.Active]);

export const UI_PLUGIN_MANIFEST_FILE = "ui.plugin.json";
export const UI_PLUGIN_MANIFEST_VERSION = 1;
export const UI_PLUGIN_SOURCES = ["local", "workspace"] as const;

const PLUGIN_ID = /^[a-z0-9][a-z0-9_-]*$/;
const ENTRY_ID = /^[a-z0-9_.-]+$/;

// ── the manifest ────────────────────────────────────────────────────────────────────────────────────────────────────

/** `ui.plugin.json`. The entries are checked one by one with `uiEntryProblems` (each is a manifest entry plus its `id`), so the schema only needs their id. */
export const UiPluginManifest = z.strictObject({
  id: str.regex(PLUGIN_ID).max(60),
  name: str.min(1).max(UI_LIMITS.label),
  version: str.min(1).max(40),
  contract: z.number().int().min(1),
  manifestVersion: z.literal(UI_PLUGIN_MANIFEST_VERSION),
  engines: z.strictObject({ harness: str.min(1).max(80).optional() }).optional(),
  source: z.enum(UI_PLUGIN_SOURCES),
  integrity: str.max(100).optional().meta({ description: "`sha256:<hex>` of the plugin's files, written by the installer and checked at load" }),
  entries: z.array(z.looseObject({ id: str })).min(1).max(UI_LIMITS.entriesPerOwner),
});
export type UiPluginManifest = z.infer<typeof UiPluginManifest>;

const KNOWN_SCOPES: readonly string[] = Object.values(Scope);

/** What the host is, for the compatibility gate. */
export interface UiPluginHost {
  readonly hostContract: number;
  readonly hostVersion: string;
}

export interface UiPluginFolder extends UiPluginHost {
  readonly folderName: string;
}

/** What a plugin needs that this host does not give: the body of the `incompatible` refusal. */
export const UiPluginUnmet = z.strictObject({
  contract: z.strictObject({ need: z.number().int(), have: z.number().int() }).optional(),
  engines: z.strictObject({ need: str, have: str }).optional(),
  scope: z.array(str).optional().meta({ description: "`requires.scope` names that are not scopes of this host" }),
});
export type UiPluginUnmet = z.infer<typeof UiPluginUnmet>;

/** The structured refusal of an install (`code: "incompatible"`), given before any file is written. */
export const UiPluginIncompatible = z.strictObject({ code: z.literal("incompatible"), unmet: UiPluginUnmet });
export type UiPluginIncompatible = z.infer<typeof UiPluginIncompatible>;

/** The override of a person: this plugin version against exactly this host version. Not inherited by an upgrade of either. */
export const UiPluginAcceptRisk = z.strictObject({ plugin: str.min(1), version: str.min(1), host: str.min(1) });
export type UiPluginAcceptRisk = z.infer<typeof UiPluginAcceptRisk>;

/** Whether `accept` covers this exact plugin, version and host. */
export const acceptsRisk = (accept: UiPluginAcceptRisk | undefined, plugin: string, version: string, host: string): boolean =>
  accept !== undefined && accept.plugin === plugin && accept.version === version && accept.host === host;

type Triple = [number, number, number];

const parseTriple = (text: string): Triple => {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/.exec(text);
  if (match === null) {
    throw new Error(`not a version: ${text}`);
  }
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
};

const compareTriples = (left: Triple, right: Triple): number => left[0] - right[0] || left[1] - right[1] || left[2] - right[2];

/** The first version above every one that starts like `base` up to `index` (0 major, 1 minor, 2 patch). */
const bump = (base: Triple, index: number): Triple => (index === 0 ? [base[0] + 1, 0, 0] : index === 1 ? [base[0], base[1] + 1, 0] : [base[0], base[1], base[2] + 1]);

/** One comparator (`^1.2`, `~1.2.3`, `>=1`, `<2`, `1.x`, `1.2.3`, `*`) against a version. Throws on one it cannot read. */
const comparatorHolds = (comparator: string, version: Triple): boolean => {
  const match = /^(\^|~|>=|<=|>|<|=)?(.*)$/.exec(comparator)!;
  const op = match[1] ?? "=";
  const body = match[2]!.replace(/^v/, "");
  const parts = body === "" ? ["*"] : body.split(".");
  const wild = parts.findIndex((part) => part === "x" || part === "X" || part === "*");
  const given = wild === -1 ? parts.length : wild;
  if (given === 0) {
    return true;
  }
  const base = parseTriple(parts.slice(0, given).join("."));
  const atLeast = compareTriples(version, base) >= 0;
  const last = Math.min(given, 3) - 1;
  switch (op) {
    case "^":
      return atLeast && compareTriples(version, bump(base, base[0] > 0 || given === 1 ? 0 : base[1] > 0 || given === 2 ? 1 : 2)) < 0;
    case "~":
      return atLeast && compareTriples(version, bump(base, given === 1 ? 0 : 1)) < 0;
    case ">=":
      return atLeast;
    case ">":
      return compareTriples(version, bump(base, last)) >= 0;
    case "<":
      return compareTriples(version, base) < 0;
    case "<=":
      return compareTriples(version, bump(base, last)) < 0;
    default:
      return atLeast && compareTriples(version, bump(base, last)) < 0;
  }
};

/** Whether the semver range (`||` alternatives of space separated comparators) excludes the version. An unreadable range excludes. Self-contained: this package runs in a browser, so it uses no runtime semver helper. */
const rangeExcludes = (range: string, version: string): boolean => {
  try {
    const have = parseTriple(version);
    return !range.split("||").some((alternative) => alternative.trim().split(/\s+/).every((comparator) => comparatorHolds(comparator, have)));
  } catch {
    return true;
  }
};

const asRecord = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** The compatibility gate: what the manifest needs that the host does not give, or null. Reads what it can of a manifest that may be malformed. */
export function uiPluginUnmet(manifest: unknown, host: UiPluginHost): UiPluginUnmet | null {
  const found = asRecord(manifest);
  const unmet: { -readonly [K in keyof UiPluginUnmet]: UiPluginUnmet[K] } = {};
  if (typeof found["contract"] === "number" && found["contract"] > host.hostContract) {
    unmet.contract = { need: found["contract"], have: host.hostContract };
  }
  const range = asRecord(found["engines"])["harness"];
  if (typeof range === "string" && rangeExcludes(range, host.hostVersion)) {
    unmet.engines = { need: range, have: host.hostVersion };
  }
  const scopes: string[] = [];
  for (const entry of Array.isArray(found["entries"]) ? found["entries"] : []) {
    const needed = asRecord(asRecord(entry)["requires"])["scope"];
    for (const scope of Array.isArray(needed) ? needed : []) {
      if (typeof scope === "string" && !KNOWN_SCOPES.includes(scope) && !scopes.includes(scope)) {
        scopes.push(scope);
      }
    }
  }
  if (scopes.length > 0) {
    unmet.scope = scopes;
  }
  return Object.keys(unmet).length === 0 ? null : unmet;
}

/** The unmet needs, one line each. */
export function uiPluginUnmetMessages(unmet: UiPluginUnmet): string[] {
  return [
    ...(unmet.contract === undefined ? [] : [`contract ${unmet.contract.need} is above this host's contract ${unmet.contract.have}`]),
    ...(unmet.engines === undefined ? [] : [`engines.harness "${unmet.engines.need}" excludes the running version ${unmet.engines.have}`]),
    ...(unmet.scope ?? []).map((scope) => `requires.scope "${scope}" is not a known scope`),
  ];
}

/** The reasons the manifest is not a good plugin apart from the compatibility gate (shape, ids, entries), one line each. */
export function uiPluginStructureProblems(manifest: unknown, folderName: string): string[] {
  const parsed = UiPluginManifest.safeParse(manifest);
  if (!parsed.success) {
    return uiSchemaProblems(UiPluginManifest, manifest, parsed.error.issues, "(manifest)");
  }
  const problems: string[] = [];
  const plugin = parsed.data;
  if (plugin.id !== folderName) {
    problems.push(`id "${plugin.id}" must equal the folder name "${folderName}"`);
  }
  const seen = new Set<string>();
  for (const { id, ...entry } of plugin.entries) {
    if (!ENTRY_ID.test(id)) {
      problems.push(`entry "${id}": the id is a lower case name (letters, digits, "_", "." and "-")`);
    }
    if (!id.startsWith(`${plugin.id}.`)) {
      problems.push(`entry "${id}": the id must start with "${plugin.id}."`);
    }
    if (seen.has(id)) {
      problems.push(`entry "${id}": the id is used twice`);
    }
    seen.add(id);
    problems.push(...uiEntryProblems(entry).map((problem) => `entry "${id}": ${problem}`));
    if ((entry as { kind?: unknown }).kind === "module" && plugin.contract < 5) {
      problems.push(`entry "${id}": a plugin with a module entry declares contract 5 or higher`);
    }
  }
  return problems;
}

/** Every reason a manifest is refused: the structure and the compatibility gate. An empty list means it is good for this host. */
export function uiPluginProblems(manifest: unknown, context: UiPluginFolder): string[] {
  const unmet = uiPluginUnmet(manifest, context);
  return [...uiPluginStructureProblems(manifest, context.folderName), ...(unmet === null ? [] : uiPluginUnmetMessages(unmet))];
}

// ── the wire shapes of the tools and the methods ────────────────────────────────────────────────────────────────────

/** The typed answer of an install, a disable or a restore: only `applied` means the change is in effect. */
export const UiPluginApplication = z.object({
  application: z.enum(["applied", "restart_required", "failed"]),
  next_step: str.optional(),
  problems: z.array(str).optional(),
});
export type UiPluginApplication = z.infer<typeof UiPluginApplication>;

const SourceFiles = {
  path: str.min(1).optional().meta({ description: "A folder on the engine's machine that holds the plugin" }),
  files: z.record(str.min(1).max(200), str.max(UI_LIMITS.text * 10)).optional().meta({ description: "Or the plugin's files inline: relative path to text" }),
};
const oneSource = (params: { path?: string | undefined; files?: Record<string, string> | undefined }): boolean => (params.path === undefined) !== (params.files === undefined);
const ONE_SOURCE = "give either `path` or `files`, not both and not neither";

export const UiPluginInstallParams = z.strictObject({
  ...SourceFiles,
  status: UiPluginInstallStatusWire.default(UiPluginStatus.Preview),
  accept_risk: UiPluginAcceptRisk.optional(),
}).refine(oneSource, ONE_SOURCE);
export const UiPluginValidateParams = z.strictObject(SourceFiles).refine(oneSource, ONE_SOURCE);

export const UiPluginInstallResult = UiPluginApplication.extend({
  plugin: str.optional(),
  version: str.optional(),
  document_version: z.number().int().optional().meta({ description: "The `ui_plugin` version recorded for this install" }),
  refusal: UiPluginIncompatible.optional(),
});
export type UiPluginInstallResult = z.infer<typeof UiPluginInstallResult>;

export const UiPluginEntrySummary = z.object({ id: str, slot: str, kind: str, label: str.optional() });

export const UiPluginValidateResult = z.object({
  ok: z.boolean(),
  problems: z.array(str),
  refusal: UiPluginIncompatible.optional(),
  plugin: str.optional(),
  version: str.optional(),
  entries: z.array(UiPluginEntrySummary),
  has_module: z.boolean(),
});
export type UiPluginValidateResult = z.infer<typeof UiPluginValidateResult>;

/** The result of `ui_plugin_write` op `preview` (mode B, source preview): where to open it, what runs, where the logs are. */
export const UiPluginPreviewResult = z.object({
  url: str,
  api_url: str,
  port: z.number().int(),
  log_paths: z.array(str),
  processes: z.array(str),
  next_step: str,
});
export type UiPluginPreviewResult = z.infer<typeof UiPluginPreviewResult>;

export const UiPluginListItem = z.object({
  id: str,
  name: str,
  version: str,
  status: UiPluginStatusWire,
  last_error: str.nullable(),
  refusals: z.array(z.object({ path: str, message: str })),
  entries: z.array(UiPluginEntrySummary),
  has_module: z.boolean(),
  origin: PluginOriginWire.meta({ description: "Always `user`: an installed UI plugin is the person's or an agent's own" }),
});
export type UiPluginListItem = z.infer<typeof UiPluginListItem>;
export const UiPluginListResult = z.object({ items: z.array(UiPluginListItem) });

export const UiPluginSetStatusParams = z.strictObject({ id: str.min(1), status: UiPluginStatusWire });
export const UiPluginRemoveParams = z.strictObject({ id: str.min(1) });
/** The answer of a remove: the `ui_plugin` version that holds the plugin now, to give to `ui.plugins.restore`. */
export const UiPluginRemoveResult = UiPluginApplication.extend({ document_version: z.number().int().optional().meta({ description: "The version recorded just before the folder was deleted; restore it to undo" }) });
export type UiPluginRemoveResult = z.infer<typeof UiPluginRemoveResult>;
export const UiPluginRestoreParams = z.strictObject({ id: str.min(1), version: z.number().int().min(1).meta({ description: "The `ui_plugin` document version to put back" }) });

/** The event of `ui.watch`: the served set may have changed, refetch `ui.contributions.list`. */
export const UiChangedEvent = z.object({ revision: z.number().int().optional() });
export const UI_CHANGED_EVENT = "ui_changed";
