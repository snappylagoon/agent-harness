import { type PluginChangeOp, type PluginReactionAction, type PluginReactionFilter, DEFAULT_REACTION_BACKOFF_SECONDS, DEFAULT_REACTION_MAX_ATTEMPTS, PluginDataState, PluginDataTier, PluginDataVectorMetric, PluginDataVectorState, PluginReactionDeliveryState } from "@agent-harness/core";
import type { Init } from "./Init";

/** A plugin collection's ledger row (docs/PLUGIN_DATA.md): its tier, applied schema version and lifecycle state (`PluginDataState`). */
/** When a row was created and last changed; the repository stamps them, null before. */
export type RecordStamps = {
  createdAt: Date | null;
  updatedAt: Date | null;
};

/** The one change stamp of a row that has no creation time of its own. */
export type UpdatedStamp = { updatedAt: Date | null };

export type PluginCollectionRecord = RecordStamps & {
  tenant: string;
  plugin: string;
  name: string;
  tier: PluginDataTier;
  schemaVersion: number;
  state: string;
  checksum: string;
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
/** The generations of a collection's vectors: the one that serves and the one being built; null while there is none. */
export type PluginVectorGenerationsRecord = {
  activeGeneration: number | null;
  buildingGeneration: number | null;
};

export type PluginVectorStateRecord = PluginVectorGenerationsRecord & UpdatedStamp & {
  tenant: string;
  plugin: string;
  collection: string;
  state: PluginDataVectorState;
  model: string;
  dimension: number;
  metric: PluginDataVectorMetric;
  reason: string | null;
};

export function newPluginVectorState(init: Init<PluginVectorStateRecord, "tenant" | "plugin" | "collection" | "model" | "dimension">): PluginVectorStateRecord {
  return { state: PluginDataVectorState.Empty, activeGeneration: null, buildingGeneration: null, metric: PluginDataVectorMetric.Cosine, reason: null, updatedAt: null, ...init };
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

/** One change of a document (`plugin_events`), written with the row in one unit. `before` and `after` have the `secret` fields redacted; both are null past the size cap. */
export type PluginEventRecord = {
  /** The order, and the replay cursor. Given by the store on insert. */
  seq: number;
  /** A id (a UUID, newId): the dedupe key of a consumer. */
  id: string;
  tenant: string;
  plugin: string;
  collection: string;
  recordId: string;
  op: PluginChangeOp;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  /** The names of the fields that differ (secret ones included, no values). */
  changed: string[] | null;
  version: number;
  schemaVersion: number;
  scopeKind: string;
  scopeId: string;
  occurredAt: Date;
  causedBy: Record<string, unknown> | null;
  correlationId: string | null;
  depth: number;
};

/** A reaction binding (`plugin_reactions`): a change of a collection bound to an action. A null scope is every scope of the collection. */
export type PluginReactionRecord = {
  id: string;
  tenant: string;
  plugin: string;
  collection: string;
  scopeKind: string | null;
  scopeId: string | null;
  ops: PluginChangeOp[];
  filter: PluginReactionFilter | null;
  action: PluginReactionAction;
  enabled: boolean;
  maxAttempts: number;
  backoffSeconds: number[];
  createdBy: string;
  createdAt: Date | null;
  /** The seq of the last event the dispatcher looked at. */
  cursorSeq: number;
};

export function newPluginReaction(init: Init<PluginReactionRecord, "id" | "tenant" | "plugin" | "collection" | "ops" | "action" | "createdBy">): PluginReactionRecord {
  return {
    scopeKind: null,
    scopeId: null,
    filter: null,
    enabled: true,
    maxAttempts: DEFAULT_REACTION_MAX_ATTEMPTS,
    backoffSeconds: [...DEFAULT_REACTION_BACKOFF_SECONDS],
    createdAt: null,
    cursorSeq: 0,
    ...init,
  };
}

/** One event for one reaction (`plugin_reaction_deliveries`); `(reactionId, eventId)` is the dedupe key `reaction:event`. */
/** The retry bookkeeping of a delivery row: when the next attempt is due and why the last one failed. */
export type PluginReactionRetryRecord = {
  nextAttemptAt: Date | null;
  lastError: string | null;
};

export type PluginReactionDeliveryRecord = PluginReactionRetryRecord & RecordStamps & {
  reactionId: string;
  eventId: string;
  eventSeq: number;
  state: PluginReactionDeliveryState;
  attempts: number;
};

export function newPluginReactionDelivery(init: Init<PluginReactionDeliveryRecord, "reactionId" | "eventId" | "eventSeq">): PluginReactionDeliveryRecord {
  return { state: PluginReactionDeliveryState.Pending, attempts: 0, nextAttemptAt: null, lastError: null, createdAt: null, updatedAt: null, ...init };
}
