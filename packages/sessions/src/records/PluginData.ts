import { PluginDataState, PluginDataTier } from "@agent-harness/core";
import type { Init } from "./Init";

/** A plugin collection's ledger row (docs/PLUGIN_DATA.md): its tier, applied schema version and lifecycle state (`PluginDataState`). */
export type PluginCollectionRecord = {
  tenant: string;
  plugin: string;
  name: string;
  tier: PluginDataTier;
  schemaVersion: number;
  state: string;
  checksum: string;
  createdAt: Date | null;
  updatedAt: Date | null;
};

export function newPluginCollection(init: Init<PluginCollectionRecord, "tenant" | "plugin" | "name">): PluginCollectionRecord {
  return { tier: PluginDataTier.Document, schemaVersion: 1, state: PluginDataState.Declared, checksum: "", createdAt: null, updatedAt: null, ...init };
}

/** One applied schema version of a collection, with the checksum of the migration that made it. */
export type PluginMigrationRecord = {
  tenant: string;
  plugin: string;
  collection: string;
  version: number;
  checksum: string;
  appliedAt: Date | null;
};

export function newPluginMigration(init: Init<PluginMigrationRecord, "tenant" | "plugin" | "collection" | "version" | "checksum">): PluginMigrationRecord {
  return { appliedAt: null, ...init };
}

/** One document of the document tier. The scope is data: `scopeKind` and `scopeId` are columns. A delete is soft (`deletedAt`). */
export type PluginRecord = {
  tenant: string;
  plugin: string;
  collection: string;
  scopeKind: string;
  scopeId: string;
  id: string;
  /** Starts at 1; every update and delete adds 1. */
  version: number;
  data: Record<string, unknown>;
  createdAt: Date | null;
  updatedAt: Date | null;
  deletedAt: Date | null;
};

export function newPluginRecord(init: Init<PluginRecord, "tenant" | "plugin" | "collection" | "scopeKind" | "scopeId" | "id">): PluginRecord {
  return { version: 1, data: {}, createdAt: null, updatedAt: null, deletedAt: null, ...init };
}

/** The metadata of one file attached to a document field; the bytes live in the files seam under `sha256`. One row per field of a record and hash. */
export type PluginFileRecord = {
  tenant: string;
  plugin: string;
  collection: string;
  scopeKind: string;
  scopeId: string;
  recordId: string;
  field: string;
  sha256: string;
  bytes: number;
  mediaType: string;
  /** The original file name. */
  name: string;
  createdAt: Date | null;
};

export function newPluginFile(
  init: Init<PluginFileRecord, "tenant" | "plugin" | "collection" | "scopeKind" | "scopeId" | "recordId" | "field" | "sha256" | "bytes">,
): PluginFileRecord {
  return { mediaType: "application/octet-stream", name: "", createdAt: null, ...init };
}
