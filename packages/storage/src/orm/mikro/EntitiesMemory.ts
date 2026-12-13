/**
 * The mikro adapter's schema, part: memories, memory changes and tombstones. Same rules as `EntitiesCore.ts`: one `EntitySchema`
 * per table (`Columns.ts`), property for property the record's fields.
 */

import type { EntitySchema } from "@mikro-orm/core";

import { newSessionMemory, newSessionMemoryChange, newSessionMemoryLabel, newSessionMemoryTombstone } from "@agent-harness/sessions";
import { type RecordEntity, epoch, flag, json, nullableText, partialUnique, reference, table, text } from "./Columns";
import { SessionEntity, SessionTimelineEntity, SessionTurnEntity } from "./EntitiesCore";
import { TagsJson } from "./Types";

export const SessionMemoryEntity: EntitySchema<any> = table(
  "SessionMemory",
  "session_memories",
  {
    id: text("id", { primary: true }),
    sessionId: reference(() => SessionEntity, "session_id"),
    timelineId: reference(() => SessionTimelineEntity, "timeline_id"),
    sourceTurnId: reference(() => SessionTurnEntity, "source_turn_id"),
    kind: text("kind"),
    statement: text("statement"),
    supersededBy: nullableText("superseded_by"),
    createdAt: epoch("created_at"),
    tenant: text("tenant"),
    agentRef: nullableText("agent_ref"),
    sessionType: nullableText("session_type"),
    ownerId: nullableText("owner_id"),
    teamRef: nullableText("team_ref"),
    origin: text("origin"),
    createdBy: nullableText("created_by"),
    clusterId: nullableText("cluster_id"),
    tags: { type: TagsJson, fieldName: "tags" },
    externalKey: nullableText("external_key"),
    statementHash: text("statement_hash"),
    embeddingModel: nullableText("embedding_model"),
  },
  {
    indexes: [
      { name: "ix_session_memories_session_id", properties: ["sessionId"] },
      { name: "ix_session_memories_tenant_agent", properties: ["tenant", "agentRef", "createdAt"] },
      { name: "ix_session_memories_tenant_type", properties: ["tenant", "sessionType", "createdAt"] },
      { name: "ix_session_memories_tenant_team", properties: ["tenant", "teamRef", "createdAt"] },
      { name: "ix_session_memories_cluster", properties: ["clusterId", "createdAt"] },
      { name: "ix_session_memories_statement", properties: ["tenant", "agentRef", "statementHash"] },
      partialUnique("ix_session_memories_external_key", "session_memories", "\"session_id\", \"external_key\"", "external_key is not null"),
    ],
  },
);

export const SessionMemoryChangeEntity: EntitySchema<any> = table(
  "SessionMemoryChange",
  "session_memory_changes",
  {
    id: text("id", { primary: true }),
    sessionId: reference(() => SessionEntity, "session_id"),
    tenant: text("tenant"),
    action: text("action"),
    memoryIds: json("memory_ids"),
    at: epoch("at", { nullable: false }),
    sourceTurnId: nullableText("source_turn_id"),
    oldStatement: nullableText("old_statement"),
    newStatement: nullableText("new_statement"),
    by: nullableText("by"),
    publishedAt: epoch("published_at"),
  },
  { indexes: [{ name: "ix_session_memory_changes_session", properties: ["sessionId", "at"] }] },
);

export const SessionMemoryTombstoneEntity: EntitySchema<any> = table(
  "SessionMemoryTombstone",
  "session_memory_tombstones",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    agentRef: text("agent_ref"),
    visibility: text("visibility"),
    ownerId: nullableText("owner_id"),
    teamRef: nullableText("team_ref"),
    statementHash: text("statement_hash"),
    createdBy: nullableText("created_by"),
    createdAt: epoch("created_at"),
  },
  { indexes: [{ name: "ix_session_memory_tombstones_boundary", properties: ["tenant", "agentRef", "statementHash"] }] },
);

// The label registry: a table of its own, so `createSchema` adds it to an existing store. A name is unique per tenant, kept lower case.
export const SessionMemoryLabelEntity: EntitySchema<any> = table(
  "SessionMemoryLabel",
  "memory_labels",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    name: text("name"),
    purpose: text("purpose"),
    system: flag("system"),
    description: text("description"),
    origin: text("origin"),
    createdBy: nullableText("created_by"),
    createdAt: epoch("created_at"),
  },
  { uniques: [{ name: "uq_memory_labels_tenant_name", properties: ["tenant", "name"] }] },
);

/** This group's entities, in the order `createSchema` may make them. */
export const MEMORY_ENTITIES: readonly EntitySchema<any>[] = [SessionMemoryEntity, SessionMemoryChangeEntity, SessionMemoryTombstoneEntity, SessionMemoryLabelEntity];

/** A record's fields, from its `newX` factory, with the entity that stores it. */
export const MEMORY_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  SessionMemory: {
    entity: SessionMemoryEntity,
    fields: Object.keys(
      newSessionMemory({ sessionId: "s", timelineId: "t", sourceTurnId: "u", kind: "fact", statement: "x", tenant: "t", agentRef: "a", sessionType: "c", ownerId: "o" }),
    ),
  },
  SessionMemoryChange: {
    entity: SessionMemoryChangeEntity,
    fields: Object.keys(newSessionMemoryChange({ sessionId: "s", tenant: "t", action: "added", memoryIds: [], at: new Date() } as never)),
  },
  SessionMemoryLabel: { entity: SessionMemoryLabelEntity, fields: Object.keys(newSessionMemoryLabel({ tenant: "t", name: "n" })) },
  SessionMemoryTombstone: {
    entity: SessionMemoryTombstoneEntity,
    fields: Object.keys(
      newSessionMemoryTombstone({ tenant: "t", agentRef: "a", visibility: "tenant", statementHash: "h" } as never),
    ),
  },
};
