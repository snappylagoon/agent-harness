/** Names of plugin data: tiers, scopes, field types, lifecycle states. Wire spelling is snake_case. */

export const PluginDataTier = { Document: "document", Table: "table" } as const;
export type PluginDataTier = (typeof PluginDataTier)[keyof typeof PluginDataTier];

/** The ONE const that owns the `scope_kind` values. Scope is data: the set is open, so a type is a string; use `isKnownScope`. */
export const PluginDataScope = { Global: "global", User: "user", Project: "project", Session: "session" } as const;
export type PluginDataScope = string;
export const PLUGIN_DATA_DEFAULT_SCOPE = PluginDataScope.User;
const KNOWN_SCOPES: ReadonlySet<string> = new Set(Object.values(PluginDataScope));
export function isKnownScope(value: string): boolean {
  return KNOWN_SCOPES.has(value);
}

/** Whether a collection is on the public API. */
export const PluginDataApi = { None: "none", Read: "read", ReadWrite: "read_write" } as const;
export type PluginDataApi = (typeof PluginDataApi)[keyof typeof PluginDataApi];

export const PluginDataFieldType = {
  Text: "text",
  Int: "int",
  Real: "real",
  Bool: "bool",
  Json: "json",
  Time: "time",
  Vector: "vector",
  File: "file",
} as const;
export type PluginDataFieldType = (typeof PluginDataFieldType)[keyof typeof PluginDataFieldType];

export const PluginDataVectorMetric = { Cosine: "cosine", Dot: "dot", L2: "l2" } as const;
export type PluginDataVectorMetric = (typeof PluginDataVectorMetric)[keyof typeof PluginDataVectorMetric];

/** Collection lifecycle states. */
export const PluginDataState = {
  Declared: "declared",
  Migrating: "migrating",
  Active: "active",
  Disabled: "disabled",
  Removing: "removing",
  Removed: "removed",
  Failed: "failed",
} as const;
export type PluginDataState = (typeof PluginDataState)[keyof typeof PluginDataState];

/** Lifecycle events: commands (Declare, Disable, Enable, RemoveRequested) and facts (the rest). */
export const PluginDataEventKind = {
  Declare: "declare",
  MigrationStarted: "migration_started",
  MigrationSucceeded: "migration_succeeded",
  MigrationFailed: "migration_failed",
  Disable: "disable",
  Enable: "enable",
  RemoveRequested: "remove_requested",
  RemoveCompleted: "remove_completed",
} as const;
export type PluginDataEventKind = (typeof PluginDataEventKind)[keyof typeof PluginDataEventKind];

export const PLUGIN_TABLE_PREFIX = "plg_";
export const PLUGIN_TABLE_SEPARATOR = "__";
export const PLUGIN_TABLE_NAME_MAX_BYTES = 63;
