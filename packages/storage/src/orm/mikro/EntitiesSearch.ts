
import { hotIndexesFor } from "./Indexes";
import type { EntitySchema } from "@mikro-orm/core";

import { newEmbeddingJob, newSessionTurnEdge, newSessionVector } from "@agent-harness/sessions";
import { type RecordEntity, constraint, epoch, integer, nullableText, orderedIndex, reference, table, text } from "./Columns";
import { SessionEntity, SessionTurnEntity } from "./EntitiesCore";
import { SessionMessageEntity } from "./EntitiesRecords";
import { VectorBlob } from "./Types";

export const SessionTurnEdgeEntity: EntitySchema<any> = table(
  "SessionTurnEdge",
  "session_turn_edges",
  {
    turnId: reference(() => SessionTurnEntity, "turn_id", { primary: true }),
    edge: text("edge", { primary: true }),
    sessionId: reference(() => SessionEntity, "session_id"),
    tenant: text("tenant"),
    role: text("role"),
    messageId: text("message_id"),
    fk_message: constraint(() => SessionMessageEntity, ["turn_id", "message_id"], ["turn_id", "id"]),
  },
  { indexes: [...hotIndexesFor("session_turn_edges"), { name: "ix_session_turn_edges_session_id", properties: ["sessionId"] }] },
);

export const SessionVectorEntity: EntitySchema<any> = table(
  "SessionVector",
  "session_vectors",
  {
    ownerKind: text("owner_kind", { primary: true }),
    ownerId: text("owner_id", { primary: true }),
    model: text("model", { primary: true }),
    partIndex: integer("part_index", { primary: true }),
    chunkIndex: integer("chunk_index", { primary: true }),
    tenant: text("tenant"),
    sessionId: reference(() => SessionEntity, "session_id"),
    modality: text("modality"),
    dimensions: integer("dimensions"),
    vector: { type: VectorBlob, fieldName: "vector" },
    embeddedAt: epoch("embedded_at", { nullable: false }),
  },
  {
    indexes: [
      orderedIndex(
        "ix_session_vectors_recency",
        "session_vectors",
        '"tenant", "owner_kind", "model", "dimensions", "embedded_at" desc, "owner_id", "part_index", "chunk_index"',
      ),
      { name: "ix_session_vectors_session_id", properties: ["sessionId"] },
    ],
  },
);

export const EmbeddingJobEntity: EntitySchema<any> = table(
  "EmbeddingJob",
  "embedding_jobs",
  {
    ownerKind: text("owner_kind", { primary: true }),
    ownerId: text("owner_id", { primary: true }),
    tenant: text("tenant"),
    model: text("model"),
    attempts: integer("attempts"),
    lastError: nullableText("last_error"),
    state: text("state"),
    enqueuedAt: epoch("enqueued_at"),
  },
  { indexes: [{ name: "ix_embedding_jobs_queue", properties: ["ownerKind", "state", "enqueuedAt"] }, { name: "ix_embedding_jobs_tenant", properties: ["tenant", "state"] }] },
);

export const EmbeddingClaimEntity: EntitySchema<any> = table(
  "EmbeddingClaim",
  "embedding_claims",
  {
    ownerKind: text("owner_kind", { primary: true }),
    ownerId: text("owner_id", { primary: true }),
    claimedBy: text("claimed_by"),
    claimedUntil: epoch("claimed_until"),
  },
  { indexes: [{ name: "ix_embedding_claims_by", properties: ["claimedBy"] }] },
);

export const SEARCH_ENTITIES: readonly EntitySchema<any>[] = [SessionTurnEdgeEntity, SessionVectorEntity, EmbeddingJobEntity, EmbeddingClaimEntity];

export const SEARCH_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  SessionTurnEdge: {
    entity: SessionTurnEdgeEntity,
    fields: Object.keys(newSessionTurnEdge({ turnId: "t", edge: "first", sessionId: "s", tenant: "t", role: "user", messageId: "m" })),
  },
  SessionVector: {
    entity: SessionVectorEntity,
    fields: Object.keys(newSessionVector({ ownerKind: "edge", ownerId: "o", tenant: "t", sessionId: "s", model: "m", vector: [] })),
  },
  EmbeddingJob: {
    entity: EmbeddingJobEntity,
    fields: Object.keys(newEmbeddingJob({ ownerKind: "edge", ownerId: "o", tenant: "t", model: "m" })),
  },
};
