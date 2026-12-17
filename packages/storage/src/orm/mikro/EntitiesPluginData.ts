/** The mikro adapter's schema, part: plugin data (`plugin_collections`, `plugin_migrations`, `plugin_records`, `plugin_events`, `plugin_files`, `plugin_vectors`, `plugin_vector_states`, `plugin_reactions`, `plugin_reaction_deliveries`). Scope is data: two columns. */

import type { EntitySchema } from "@mikro-orm/core";

import { type RecordEntity, epoch, flag, integer, json, nullableText, table, text } from "./Columns";
import { VectorBlob } from "./Types";

export const PluginCollectionEntity: EntitySchema<any> = table("PluginCollection", "plugin_collections", {
  tenant: text("tenant", { primary: true }),
  plugin: text("plugin", { primary: true }),
  name: text("name", { primary: true }),
  tier: text("tier"),
  schemaVersion: integer("schema_version"),
  state: text("state"),
  checksum: text("checksum"),
  createdAt: epoch("created_at"),
  updatedAt: epoch("updated_at"),
});

export const PluginMigrationEntity: EntitySchema<any> = table("PluginMigration", "plugin_migrations", {
  tenant: text("tenant", { primary: true }),
  plugin: text("plugin", { primary: true }),
  collection: text("collection", { primary: true }),
  version: integer("version", { primary: true }),
  checksum: text("checksum"),
  appliedAt: epoch("applied_at"),
});

export const PluginRecordEntity: EntitySchema<any> = table(
  "PluginRecord",
  "plugin_records",
  {
    tenant: text("tenant", { primary: true }),
    plugin: text("plugin", { primary: true }),
    collection: text("collection", { primary: true }),
    scopeKind: text("scope_kind", { primary: true }),
    scopeId: text("scope_id", { primary: true }),
    id: text("id", { primary: true }),
    version: integer("version"),
    data: json("data"),
    createdAt: epoch("created_at"),
    updatedAt: epoch("updated_at"),
    deletedAt: epoch("deleted_at"),
    // hidden: set by the vector writer only (what the last embedding was made from); not part of the record
    embeddedAt: epoch("embedded_at"),
    embeddedModel: nullableText("embedded_model"),
    embeddedHash: nullableText("embedded_hash"),
  },
  { indexes: [{ name: "ix_plugin_records_list", properties: ["tenant", "plugin", "collection", "scopeKind", "scopeId", "updatedAt"] }] },
);

export const PluginFileEntity: EntitySchema<any> = table(
  "PluginFile",
  "plugin_files",
  {
    tenant: text("tenant", { primary: true }),
    plugin: text("plugin", { primary: true }),
    collection: text("collection", { primary: true }),
    scopeKind: text("scope_kind", { primary: true }),
    scopeId: text("scope_id", { primary: true }),
    recordId: text("record_id", { primary: true }),
    field: text("field", { primary: true }),
    sha256: text("sha256", { primary: true }),
    bytes: integer("bytes"),
    mediaType: text("media_type"),
    name: text("name"),
    createdAt: epoch("created_at"),
  },
  { indexes: [{ name: "ix_plugin_files_sha", properties: ["tenant", "plugin", "collection", "sha256"] }] },
);

// `seq` is an autoincrement integer key (AUTOINCREMENT on SQLite and libSQL, an identity sequence on PostgreSQL); a writer takes an advisory lock first on PostgreSQL.
export const PluginEventEntity: EntitySchema<any> = table(
  "PluginEvent",
  "plugin_events",
  {
    seq: integer("seq", { primary: true, autoincrement: true }),
    id: text("id"),
    tenant: text("tenant"),
    plugin: text("plugin"),
    collection: text("collection"),
    recordId: text("record_id"),
    op: text("op"),
    before: json("before", { nullable: true }),
    after: json("after", { nullable: true }),
    changed: json("changed", { nullable: true }),
    version: integer("version"),
    schemaVersion: integer("schema_version"),
    scopeKind: text("scope_kind"),
    scopeId: text("scope_id"),
    occurredAt: epoch("occurred_at", { nullable: false }),
    causedBy: json("caused_by", { nullable: true }),
    correlationId: nullableText("correlation_id"),
    depth: integer("depth"),
  },
  {
    uniques: [{ name: "uq_plugin_events_id", properties: ["id"] }],
    indexes: [{ name: "ix_plugin_events_replay", properties: ["tenant", "plugin", "collection", "seq"] }],
  },
);

/** The vectors of the records: one row per chunk of a record in one generation. The scope is in the key because an id repeats across scopes. */
export const PluginVectorEntity: EntitySchema<any> = table(
  "PluginVector",
  "plugin_vectors",
  {
    tenant: text("tenant", { primary: true }),
    plugin: text("plugin", { primary: true }),
    collection: text("collection", { primary: true }),
    scopeKind: text("scope_kind", { primary: true }),
    scopeId: text("scope_id", { primary: true }),
    recordId: text("record_id", { primary: true }),
    model: text("model", { primary: true }),
    generation: integer("generation", { primary: true }),
    chunkIndex: integer("chunk_index", { primary: true }),
    dimensions: integer("dimensions"),
    vector: { type: VectorBlob, fieldName: "vector" },
    embeddedAt: epoch("embedded_at", { nullable: false }),
  },
  { indexes: [{ name: "ix_plugin_vectors_generation", properties: ["tenant", "plugin", "collection", "generation", "embeddedAt"] }] },
);

/** The vector lifecycle of a collection (`PluginDataVectorState`): one row. */
export const PluginVectorStateEntity: EntitySchema<any> = table("PluginVectorState", "plugin_vector_states", {
  tenant: text("tenant", { primary: true }),
  plugin: text("plugin", { primary: true }),
  collection: text("collection", { primary: true }),
  state: text("state"),
  activeGeneration: integer("active_generation", { nullable: true }),
  buildingGeneration: integer("building_generation", { nullable: true }),
  model: text("model"),
  dimension: integer("dimension"),
  metric: text("metric"),
  reason: nullableText("reason"),
  updatedAt: epoch("updated_at"),
});
/** A reaction binding (docs/PLUGIN_DATA.md, "Reactions"): `ops`, `filter`, `action` and `backoff_seconds` are JSON. */
export const PluginReactionEntity: EntitySchema<any> = table(
  "PluginReaction",
  "plugin_reactions",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    plugin: text("plugin"),
    collection: text("collection"),
    scopeKind: nullableText("scope_kind"),
    scopeId: nullableText("scope_id"),
    ops: json("ops"),
    filter: json("filter", { nullable: true }),
    action: json("action"),
    enabled: flag("enabled"),
    maxAttempts: integer("max_attempts"),
    backoffSeconds: json("backoff_seconds"),
    createdBy: text("created_by"),
    createdAt: epoch("created_at"),
    cursorSeq: integer("cursor_seq"),
  },
  { indexes: [{ name: "ix_plugin_reactions_collection", properties: ["tenant", "plugin", "collection"] }] },
);

/** One event for one reaction. The key `(reaction_id, event_id)` is the dedupe key `reaction:event`. */
export const PluginReactionDeliveryEntity: EntitySchema<any> = table(
  "PluginReactionDelivery",
  "plugin_reaction_deliveries",
  {
    reactionId: text("reaction_id", { primary: true }),
    eventId: text("event_id", { primary: true }),
    eventSeq: integer("event_seq"),
    state: text("state"),
    attempts: integer("attempts"),
    nextAttemptAt: epoch("next_attempt_at"),
    lastError: nullableText("last_error"),
    createdAt: epoch("created_at"),
    updatedAt: epoch("updated_at"),
  },
  { indexes: [{ name: "ix_plugin_reaction_deliveries_due", properties: ["state", "nextAttemptAt"] }] },
);

/** This group's entities, in the order `createSchema` may make them. */
export const PLUGIN_DATA_ENTITIES: readonly EntitySchema<any>[] = [PluginCollectionEntity, PluginMigrationEntity, PluginRecordEntity, PluginEventEntity, PluginFileEntity, PluginVectorEntity, PluginVectorStateEntity, PluginReactionEntity, PluginReactionDeliveryEntity];

/** The records' fields, one by one. */
export const PLUGIN_DATA_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  PluginCollectionRecord: {
    entity: PluginCollectionEntity,
    fields: ["tenant", "plugin", "name", "tier", "schemaVersion", "state", "checksum", "createdAt", "updatedAt"],
  },
  PluginMigrationRecord: { entity: PluginMigrationEntity, fields: ["tenant", "plugin", "collection", "version", "checksum", "appliedAt"] },
  PluginRecord: {
    entity: PluginRecordEntity,
    fields: ["tenant", "plugin", "collection", "scopeKind", "scopeId", "id", "version", "data", "createdAt", "updatedAt", "deletedAt", "embeddedAt", "embeddedModel", "embeddedHash"],
  },
  PluginVectorRecord: {
    entity: PluginVectorEntity,
    fields: ["tenant", "plugin", "collection", "scopeKind", "scopeId", "recordId", "model", "generation", "chunkIndex", "dimensions", "vector", "embeddedAt"],
  },
  PluginVectorStateRecord: {
    entity: PluginVectorStateEntity,
    fields: ["tenant", "plugin", "collection", "state", "activeGeneration", "buildingGeneration", "model", "dimension", "metric", "reason", "updatedAt"],
  },
  PluginFileRecord: {
    entity: PluginFileEntity,
    fields: ["tenant", "plugin", "collection", "scopeKind", "scopeId", "recordId", "field", "sha256", "bytes", "mediaType", "name", "createdAt"],
  },
  PluginEvent: {
    entity: PluginEventEntity,
    fields: [
      "seq", "id", "tenant", "plugin", "collection", "recordId", "op", "before", "after", "changed", "version", "schemaVersion",
      "scopeKind", "scopeId", "occurredAt", "causedBy", "correlationId", "depth",
    ],
  },
  PluginReactionRecord: {
    entity: PluginReactionEntity,
    fields: ["id", "tenant", "plugin", "collection", "scopeKind", "scopeId", "ops", "filter", "action", "enabled", "maxAttempts", "backoffSeconds", "createdBy", "createdAt", "cursorSeq"],
  },
  PluginReactionDeliveryRecord: {
    entity: PluginReactionDeliveryEntity,
    fields: ["reactionId", "eventId", "eventSeq", "state", "attempts", "nextAttemptAt", "lastError", "createdAt", "updatedAt"],
  },
};
