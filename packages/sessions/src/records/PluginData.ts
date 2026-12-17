import { PluginDataState, PluginDataTier, PluginDataVectorMetric, PluginDataVectorState } from "@agent-harness/core";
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
  /** Hidden: set by the vector writer only. When, with which model and from which source-text hash the record was last embedded. */
  embeddedAt: Date | null;
  embeddedModel: string | null;
  embeddedHash: string | null;
};

export function newPluginRecord(init: Init<PluginRecord, "tenant" | "plugin" | "collection" | "scopeKind" | "scopeId" | "id">): PluginRecord {
  return { version: 1, data: {}, createdAt: null, updatedAt: null, deletedAt: null, embeddedAt: null, embeddedModel: null, embeddedHash: null, ...init };
}

/** One vector of a record of a collection (`plugin_vectors`). `generation` is the build it belongs to (a model or dimension change makes a new one); a record may have several chunks. */
export type PluginVectorRecord = {
  tenant: string;
  plugin: string;
  collection: string;
  scopeKind: string;
  scopeId: string;
  recordId: string;
  model: string;
  generation: number;
  chunkIndex: number;
  /** Must equal `vector.length`: a vector is never truncated or padded. */
  dimensions: number;
  vector: readonly number[];
  embeddedAt: Date | null;
};

export function newPluginVector(
  init: Init<PluginVectorRecord, "tenant" | "plugin" | "collection" | "scopeKind" | "scopeId" | "recordId" | "model" | "generation" | "vector">,
): PluginVectorRecord {
  return { chunkIndex: 0, dimensions: init.vector.length, embeddedAt: null, ...init };
}

/** The vector lifecycle of one collection (`plugin_vector_states`; `PluginDataVectorState`): which generation serves, which is built, and what they are made with. */
export type PluginVectorStateRecord = {
  tenant: string;
  plugin: string;
  collection: string;
  state: PluginDataVectorState;
  activeGeneration: number | null;
  buildingGeneration: number | null;
  model: string;
  dimension: number;
  metric: PluginDataVectorMetric;
  reason: string | null;
  updatedAt: Date | null;
};

export function newPluginVectorState(init: Init<PluginVectorStateRecord, "tenant" | "plugin" | "collection" | "model" | "dimension">): PluginVectorStateRecord {
  return { state: PluginDataVectorState.Empty, activeGeneration: null, buildingGeneration: null, metric: PluginDataVectorMetric.Cosine, reason: null, updatedAt: null, ...init };
}
