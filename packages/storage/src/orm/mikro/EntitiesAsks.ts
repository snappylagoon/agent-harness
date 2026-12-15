/**
 * The mikro adapter's schema, part: requests and approval asks (the usage tables are in `EntitiesRecords.ts`). Same rules as
 * `EntitiesCore.ts`: one `EntitySchema` per table (`Columns.ts`), property for property the record's fields.
 */

import type { EntitySchema } from "@mikro-orm/core";

import { AiMessageSchema } from "@agent-harness/core";
import { newSessionApprovalAsk, newSessionApprovalClaim, newSessionQueueLease, newSessionRequest, newSessionTurnAction } from "@agent-harness/sessions";
import { type RecordEntity, epoch, integer, json, nullableText, partialUnique, reference, table, text, typedJson } from "./Columns";
import { SessionEntity } from "./EntitiesCore";

export const SessionRequestEntity: EntitySchema<any> = table(
  "SessionRequest",
  "session_requests",
  {
    id: text("id", { primary: true }),
    sessionId: reference(() => SessionEntity, "session_id"),
    seq: integer("seq"),
    kind: text("kind"),
    disposition: text("disposition"),
    state: text("state"),
    content: typedJson(AiMessageSchema, "content"),
    authorId: text("author_id"),
    authorKind: text("author_kind"),
    options: json("options"),
    reason: nullableText("reason"),
    idempotencyKey: nullableText("idempotency_key"),
    // lineage, not integrity: no foreign keys, so a request outlives the turn it became
    timelineId: nullableText("timeline_id"),
    appliedToTurnId: nullableText("applied_to_turn_id"),
    coalescedIntoId: nullableText("coalesced_into_id"),
    expiresAt: epoch("expires_at"),
    createdAt: epoch("created_at"),
    appliedAt: epoch("applied_at"),
  },
  {
    uniques: [{ name: "uq_session_requests_seq", properties: ["sessionId", "seq"] }],
    indexes: [
      { name: "ix_session_requests_queue", properties: ["sessionId", "state", "seq"] },
      { name: "ix_session_requests_expiry", properties: ["state", "expiresAt"] },
      partialUnique("ux_session_requests_key", "session_requests", "\"session_id\", \"idempotency_key\"", "idempotency_key is not null"),
    ],
  },
);

// A table of its own, so `createSchema` adds it to an existing store. One lease per session: the queue has one editor at a time.
export const SessionQueueLeaseEntity: EntitySchema<any> = table(
  "SessionQueueLease",
  "session_queue_leases",
  {
    id: text("id", { primary: true }),
    sessionId: reference(() => SessionEntity, "session_id"),
    requestId: text("request_id"),
    holder: text("holder"),
    expiresAt: epoch("expires_at", { nullable: false }),
    createdAt: epoch("created_at"),
  },
  {
    uniques: [{ name: "uq_session_queue_leases_session", properties: ["sessionId"] }],
    indexes: [{ name: "ix_session_queue_leases_expiry", properties: ["expiresAt"] }],
  },
);

// A table of its own: the actions on turns and who did them, append-only. Lineage, not integrity: no foreign keys.
export const SessionTurnActionEntity: EntitySchema<any> = table(
  "SessionTurnAction",
  "turn_actions",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    sessionId: text("session_id"),
    turnId: text("turn_id"),
    requestId: nullableText("request_id"),
    kind: text("kind"),
    actorId: nullableText("actor_id"),
    actorKind: nullableText("actor_kind"),
    reason: nullableText("reason"),
    at: epoch("at", { nullable: false }),
  },
  { indexes: [{ name: "ix_turn_actions_turn_kind", properties: ["turnId", "kind"] }] },
);

export const SessionApprovalAskEntity: EntitySchema<any> = table(
  "SessionApprovalAsk",
  "session_approval_asks",
  {
    id: text("id", { primary: true }),
    askId: text("ask_id"),
    rootSessionId: reference(() => SessionEntity, "root_session_id"),
    raisedSessionId: reference(() => SessionEntity, "raised_session_id"),
    raisedTurnId: text("raised_turn_id"),
    path: json("path"),
    tool: text("tool"),
    toolInput: json("tool_input"),
    title: text("title"),
    description: text("description"),
    callerId: nullableText("caller_id"),
    state: text("state"),
    answer: json("answer", { nullable: true }),
    answeredBy: nullableText("answered_by"),
    createdAt: epoch("created_at", { nullable: false }),
    expiresAt: epoch("expires_at"),
    answeredAt: epoch("answered_at"),
  },
  {
    indexes: [
      { name: "ix_session_approval_asks_root", properties: ["rootSessionId", "state"] },
      { name: "ix_session_approval_asks_raised", properties: ["raisedSessionId", "state"] },
    ],
  },
);

// A table of its own: who looks at a pending ask, one row per ask (advisory). No foreign keys: the row goes when the ask settles.
export const SessionApprovalClaimEntity: EntitySchema<any> = table("SessionApprovalClaim", "approval_claims", {
  approvalId: text("approval_id", { primary: true }),
  tenant: text("tenant"),
  claimedBy: text("claimed_by"),
  claimedAt: epoch("claimed_at", { nullable: false }),
  expiresAt: epoch("expires_at", { nullable: false }),
});

/** This group's entities, in the order `createSchema` may make them. */
export const ASKS_ENTITIES: readonly EntitySchema<any>[] = [
  SessionRequestEntity,
  SessionQueueLeaseEntity,
  SessionTurnActionEntity,
  SessionApprovalAskEntity,
  SessionApprovalClaimEntity,
];

const fieldsOf = (record: object): string[] => Object.keys(record);

/** A record's fields, from its `newX` factory, with the entity that stores it. */
export const ASKS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  SessionRequest: {
    entity: SessionRequestEntity,
    fields: fieldsOf(newSessionRequest({ sessionId: "s", seq: 1, content: {} as never, authorId: "a" })),
  },
  SessionQueueLease: {
    entity: SessionQueueLeaseEntity,
    fields: fieldsOf(newSessionQueueLease({ sessionId: "s", requestId: "r", holder: "h", expiresAt: new Date() })),
  },
  SessionTurnAction: {
    entity: SessionTurnActionEntity,
    fields: fieldsOf(newSessionTurnAction({ sessionId: "s", turnId: "t", kind: "start" })),
  },
  SessionApprovalAsk: {
    entity: SessionApprovalAskEntity,
    fields: fieldsOf(
      newSessionApprovalAsk({ askId: "a", rootSessionId: "r", raisedSessionId: "s", raisedTurnId: "t", path: [], tool: "x", createdAt: new Date() }),
    ),
  },
  SessionApprovalClaim: {
    entity: SessionApprovalClaimEntity,
    fields: fieldsOf(newSessionApprovalClaim({ approvalId: "a", claimedBy: "p", claimedAt: new Date(), expiresAt: new Date() })),
  },
};
