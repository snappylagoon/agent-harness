import { type PluginChangeOp, type PluginReactionAction, type PluginReactionFilter, DEFAULT_REACTION_BACKOFF_SECONDS, DEFAULT_REACTION_MAX_ATTEMPTS, PluginDataState, PluginDataTier, PluginDataVectorMetric, PluginDataVectorState, PluginReactionDeliveryState } from "@agent-harness/core";
import type { Init } from "./Init";

export type RecordStamps = {
  createdAt: Date | null;
  updatedAt: Date | null;
};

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

export type PluginRecord = {
  tenant: string;
  plugin: string;
  collection: string;
  scopeKind: string;
  scopeId: string;
  id: string;
  version: number;
  data: Record<string, unknown>;
  createdAt: Date | null;
  updatedAt: Date | null;
  deletedAt: Date | null;
  embeddedAt: Date | null;
  embeddedModel: string | null;
  embeddedHash: string | null;
};

export function newPluginRecord(init: Init<PluginRecord, "tenant" | "plugin" | "collection" | "scopeKind" | "scopeId" | "id">): PluginRecord {
  return { version: 1, data: {}, createdAt: null, updatedAt: null, deletedAt: null, embeddedAt: null, embeddedModel: null, embeddedHash: null, ...init };
}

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
  dimensions: number;
  vector: readonly number[];
  embeddedAt: Date | null;
};

export function newPluginVector(
  init: Init<PluginVectorRecord, "tenant" | "plugin" | "collection" | "scopeKind" | "scopeId" | "recordId" | "model" | "generation" | "vector">,
): PluginVectorRecord {
  return { chunkIndex: 0, dimensions: init.vector.length, embeddedAt: null, ...init };
}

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
  name: string;
  createdAt: Date | null;
};

export function newPluginFile(
  init: Init<PluginFileRecord, "tenant" | "plugin" | "collection" | "scopeKind" | "scopeId" | "recordId" | "field" | "sha256" | "bytes">,
): PluginFileRecord {
  return { mediaType: "application/octet-stream", name: "", createdAt: null, ...init };
}

export type PluginEventRecord = {
  seq: number;
  id: string;
  tenant: string;
  plugin: string;
  collection: string;
  recordId: string;
  op: PluginChangeOp;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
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
