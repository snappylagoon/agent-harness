/**
 * The mikro adapter's schema, part: what search is built on. Turn edges (pointers to a turn's end messages), vectors (any
 * owner, any model and size) and the embedding queue. Same rules as `EntitiesCore.ts`.
 *
 * A vector and a job name their owner by `(owner_kind, owner_id)`: an edge, a turn summary or a memory fact live in different
 * tables, so there is no foreign key to the owner, and whatever removes an owner removes its vectors and job (`Embeddings.ts`
 * of the repositories). A vector's `session_id` is a foreign key: its session can never go with a vector left.
 */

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
    // the foreign key onto the message the edge points at (shares turn_id and message_id: no column of its own)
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
      // the search scan reads the newest rows of one tenant, kind, model and size: this order serves its `limit` from the index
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

/** An embedder's lease on an owner it is embedding (`embedding_claims`): no lock is held across a model call, the claim is what keeps a second embedder off. */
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

/** This group's entities, in the order `createSchema` may make them. */
export const SEARCH_ENTITIES: readonly EntitySchema<any>[] = [SessionTurnEdgeEntity, SessionVectorEntity, EmbeddingJobEntity, EmbeddingClaimEntity];

/** A record's fields, from its `newX` factory, with the entity that stores it. */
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
