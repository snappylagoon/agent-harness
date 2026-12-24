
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
    sessionId: reference(() => SessionEntity, "session_id", { index: false }),
    seq: integer("seq"),
    kind: text("kind"),
    disposition: text("disposition"),
    state: text("state"),
    content: typedJson(AiMessageSchema, "content", { cached: true }),
    authorId: text("author_id"),
    authorKind: text("author_kind"),
    options: json("options"),
    reason: nullableText("reason"),
    idempotencyKey: nullableText("idempotency_key"),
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

export const SessionApprovalClaimEntity: EntitySchema<any> = table("SessionApprovalClaim", "approval_claims", {
  approvalId: text("approval_id", { primary: true }),
  tenant: text("tenant"),
  claimedBy: text("claimed_by"),
  claimedAt: epoch("claimed_at", { nullable: false }),
  expiresAt: epoch("expires_at", { nullable: false }),
});

export const ASKS_ENTITIES: readonly EntitySchema<any>[] = [
  SessionRequestEntity,
  SessionQueueLeaseEntity,
  SessionTurnActionEntity,
  SessionApprovalAskEntity,
  SessionApprovalClaimEntity,
];

const fieldsOf = (record: object): string[] => Object.keys(record);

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
