/**
 * The mikro adapter's schema, part: the metadata of attachments. Same rules as `EntitiesCore.ts`: one `EntitySchema` per
 * table (`Columns.ts`), property for property the record's fields.
 */

import type { EntitySchema } from "@mikro-orm/core";

import { newSessionFile, newSessionFileUnit } from "@agent-harness/sessions";
import { type RecordEntity, epoch, integer, nullableText, reference, table, text } from "./Columns";
import { SessionEntity } from "./EntitiesCore";

export const SessionFileEntity: EntitySchema<any> = table(
  "SessionFile",
  "session_files",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    sessionId: reference(() => SessionEntity, "session_id"),
    // lineage, not integrity: a message is addressed within its turn, and a file may be attached before one references it
    messageId: nullableText("message_id"),
    name: text("name"),
    mediaType: text("media_type"),
    bytes: integer("bytes"),
    sha256: text("sha256"),
    storeKey: text("store_key"),
    createdBy: text("created_by"),
    createdAt: epoch("created_at", { nullable: false }),
    deletedAt: epoch("deleted_at"),
    ingestState: text("ingest_state"),
    ingestAttempts: integer("ingest_attempts"),
    ingestError: nullableText("ingest_error"),
    ingestedAt: epoch("ingested_at"),
    extractor: nullableText("extractor"),
    extractorVersion: nullableText("extractor_version"),
    unitCount: integer("unit_count"),
    ingestClaimedBy: nullableText("ingest_claimed_by"),
    ingestClaimedUntil: epoch("ingest_claimed_until"),
  },
  {
    indexes: [
      { name: "ix_session_files_session", properties: ["sessionId"] },
      { name: "ix_session_files_hash", properties: ["tenant", "sha256"] },
      { name: "ix_session_files_key", properties: ["tenant", "storeKey"] },
      // the extraction job's claim: the oldest files waiting
      { name: "ix_session_files_ingest", properties: ["ingestState", "createdAt"] },
    ],
  },
);

export const SessionFileUnitEntity: EntitySchema<any> = table(
  "SessionFileUnit",
  "session_file_units",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    sessionId: reference(() => SessionEntity, "session_id"),
    fileId: reference(() => SessionFileEntity, "file_id"),
    unitIndex: integer("unit_index"),
    kind: text("kind"),
    label: text("label"),
    text: text("text"),
    chars: integer("chars"),
    extractor: text("extractor"),
    extractorVersion: text("extractor_version"),
    createdAt: epoch("created_at", { nullable: false }),
  },
  {
    indexes: [
      { name: "ix_session_file_units_session", properties: ["sessionId"] },
      { name: "ix_session_file_units_tenant_session", properties: ["tenant", "sessionId"] },
    ],
    uniques: [{ name: "ux_session_file_units_file_index", properties: ["fileId", "unitIndex"] }],
  },
);

/** This group's entities, in the order `createSchema` may make them. */
export const FILES_ENTITIES: readonly EntitySchema<any>[] = [SessionFileEntity, SessionFileUnitEntity];

/** A record's fields, from its `newX` factory, with the entity that stores it. */
export const FILES_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  SessionFile: {
    entity: SessionFileEntity,
    fields: Object.keys(
      newSessionFile({ tenant: "t", sessionId: "s", name: "n", mediaType: "text/plain", bytes: 0, sha256: "0".repeat(64), storeKey: "k", createdBy: "c" }),
    ),
  },
  SessionFileUnit: {
    entity: SessionFileUnitEntity,
    fields: Object.keys(
      newSessionFileUnit({ tenant: "t", sessionId: "s", fileId: "f", unitIndex: 0, kind: "page", label: "page 1", text: "x", extractor: "e", extractorVersion: "1" }),
    ),
  },
};
