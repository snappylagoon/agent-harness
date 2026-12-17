/** The mikro adapter's schema, part: plugin data (`plugin_collections`, `plugin_migrations`, `plugin_records`, `plugin_files`). Scope is data: two columns. */

import type { EntitySchema } from "@mikro-orm/core";

import { type RecordEntity, epoch, integer, json, table, text } from "./Columns";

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

/** This group's entities, in the order `createSchema` may make them. */
export const PLUGIN_DATA_ENTITIES: readonly EntitySchema<any>[] = [PluginCollectionEntity, PluginMigrationEntity, PluginRecordEntity, PluginFileEntity];

/** The records' fields, one by one. */
export const PLUGIN_DATA_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  PluginCollectionRecord: {
    entity: PluginCollectionEntity,
    fields: ["tenant", "plugin", "name", "tier", "schemaVersion", "state", "checksum", "createdAt", "updatedAt"],
  },
  PluginMigrationRecord: { entity: PluginMigrationEntity, fields: ["tenant", "plugin", "collection", "version", "checksum", "appliedAt"] },
  PluginRecord: {
    entity: PluginRecordEntity,
    fields: ["tenant", "plugin", "collection", "scopeKind", "scopeId", "id", "version", "data", "createdAt", "updatedAt", "deletedAt"],
  },
  PluginFileRecord: {
    entity: PluginFileEntity,
    fields: ["tenant", "plugin", "collection", "scopeKind", "scopeId", "recordId", "field", "sha256", "bytes", "mediaType", "name", "createdAt"],
  },
};
