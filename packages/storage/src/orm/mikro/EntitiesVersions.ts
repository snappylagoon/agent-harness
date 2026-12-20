
import type { EntitySchema } from "@mikro-orm/core";

import { newDocumentBlob, newDocumentVersion } from "@agent-harness/sessions";
import { type RecordEntity, epoch, flag, integer, json, nullableText, table, text, uniqueIndex } from "./Columns";

export const DocumentVersionEntity: EntitySchema<any> = table(
  "DocumentVersion",
  "document_versions",
  {
    id: text("id", { primary: true }),
    kind: text("kind"),
    key: text("key"),
    version: integer("version"),
    content: json("content", { nullable: true }),
    contentHash: text("content_hash"),
    parentVersion: integer("parent_version", { nullable: true }),
    restoredFrom: integer("restored_from", { nullable: true }),
    renamedFrom: nullableText("renamed_from"),
    redacted: flag("redacted"),
    purged: flag("purged"),
    author: nullableText("author"),
    source: text("source"),
    note: nullableText("note"),
    createdAt: epoch("created_at"),
  },
  {
    uniques: [uniqueIndex("ux_document_versions_key", ["kind", "key", "version"])],
    indexes: [{ name: "ix_document_versions_latest", properties: ["kind", "key", "createdAt"] }],
  },
);

export const DocumentBlobEntity: EntitySchema<any> = table("DocumentBlob", "document_blobs", {
  hash: text("hash", { primary: true }),
  text: text("text"),
  createdAt: epoch("created_at"),
});

export const VERSIONS_ENTITIES: readonly EntitySchema<any>[] = [DocumentVersionEntity, DocumentBlobEntity];

export const VERSIONS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  DocumentVersion: { entity: DocumentVersionEntity, fields: Object.keys(newDocumentVersion({ kind: "agent", key: "k", contentHash: "h", source: "app" })) },
  DocumentBlob: { entity: DocumentBlobEntity, fields: Object.keys(newDocumentBlob({ hash: "h", text: "t" })) },
};
