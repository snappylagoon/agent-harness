/**
 * The mikro adapter's schema, part: messages, tool calls, feedback, summaries, traces (and, beside them, the usage
 * ledger). Same rules as `EntitiesCore.ts`: one `EntitySchema` per table (`Columns.ts`),
 * property for property the record's fields.
 *
 * Declared here: message feedback's composite foreign key onto its message and a tool call's `repairOf` self reference onto the
 * call it repaired (both `constraint`, `Columns.ts`), and the rating checks.
 */

import { hotIndexesFor } from "./Indexes";
import type { EntitySchema } from "@mikro-orm/core";

import { AiMessageSchema } from "@agent-harness/core";
import { newSessionMessageContext, newSessionSummary, newSessionTurnSummary, newSessionTurnTrace } from "@agent-harness/sessions";
import { AiToolCallSchema } from "@agent-harness/agent/tools/Call";
import { type RecordEntity, constraint, epoch, flag, integer, json, nullableText, reference, table, text, typedJson } from "./Columns";
import { SessionEntity, SessionTimelineEntity, SessionTurnEntity } from "./EntitiesCore";

export const SessionMessageEntity: EntitySchema<any> = table(
  "SessionMessage",
  "session_messages",
  {
    turnId: reference(() => SessionTurnEntity, "turn_id", { primary: true }),
    id: text("id", { primary: true }),
    sequence: integer("sequence"),
    message: typedJson(AiMessageSchema, "message"),
    createdAt: epoch("created_at"),
  },
  { indexes: hotIndexesFor("session_messages"), uniques: [{ name: "uq_session_messages_sequence", properties: ["turnId", "sequence"] }] },
);

export const SessionTurnTraceEntity: EntitySchema<any> = table(
  "SessionTurnTrace",
  "session_turn_traces",
  {
    id: text("id", { primary: true }),
    sessionId: reference(() => SessionEntity, "session_id"),
    turnId: reference(() => SessionTurnEntity, "turn_id"),
    attempt: integer("attempt"),
    blobRef: text("blob_ref"),
    format: text("format"),
    eventCount: integer("event_count"),
    sizeBytes: integer("size_bytes"),
    startedAt: epoch("started_at"),
    endedAt: epoch("ended_at"),
  },
  {
    indexes: [
      { name: "ix_session_turn_traces_session_id", properties: ["sessionId"] },
      { name: "ix_session_turn_traces_turn_id", properties: ["turnId"] },
    ],
  },
);

export const SessionAppliedEventEntity: EntitySchema<any> = table("SessionAppliedEvent", "session_applied_events", {
  turnId: reference(() => SessionTurnEntity, "turn_id", { primary: true }),
  seq: integer("seq", { primary: true }),
  kind: text("kind"),
  appliedAt: epoch("applied_at"),
});

export const SessionToolCallEntity: EntitySchema<any> = table(
  "SessionToolCall",
  "session_tool_calls",
  {
    turnId: reference(() => SessionTurnEntity, "turn_id", { primary: true }),
    callId: text("call_id", { primary: true }),
    toolUseId: text("tool_use_id"),
    state: text("state"),
    deadline: epoch("deadline"),
    repairOf: nullableText("repair_of"),
    // the foreign key onto the call this one repairs, in the same turn (shares turn_id and repair_of: no column of its own)
    fk_repaired: constraint(() => SessionToolCallEntity, ["turn_id", "repair_of"], ["turn_id", "call_id"]),
    parkedToken: text("parked_token", { nullable: true, unique: true }),
    call: typedJson(AiToolCallSchema, "call"),
  },
  {
    indexes: [
      { name: "ix_session_tool_calls_tool_use_id", properties: ["toolUseId"] },
      { name: "ix_session_tool_calls_open", properties: ["state", "deadline"] },
    ],
  },
);

export const SessionTurnSummaryEntity: EntitySchema<any> = table(
  "SessionTurnSummary",
  "session_turn_summaries",
  {
    id: text("id", { primary: true }),
    turnId: reference(() => SessionTurnEntity, "turn_id"),
    timelineId: reference(() => SessionTimelineEntity, "timeline_id"),
    sessionId: reference(() => SessionEntity, "session_id"),
    tenant: text("tenant"),
    content: text("content"),
    tokenCount: integer("token_count"),
    replacedTokenCount: integer("replaced_token_count"),
    producedBy: text("produced_by"),
    createdAt: epoch("created_at"),
  },
  {
    indexes: [
      { name: "ix_session_turn_summaries_turn_id", properties: ["turnId"] },
      { name: "ix_session_turn_summaries_session", properties: ["tenant", "sessionId"] },
    ],
    uniques: [{ name: "uq_session_turn_summaries_turn_timeline", properties: ["turnId", "timelineId"] }],
  },
);

export const SessionSummaryEntity: EntitySchema<any> = table(
  "SessionSummary",
  "session_summaries",
  {
    id: text("id", { primary: true }),
    sessionId: reference(() => SessionEntity, "session_id"),
    timelineId: reference(() => SessionTimelineEntity, "timeline_id"),
    throughTurnId: reference(() => SessionTurnEntity, "through_turn_id"),
    revision: integer("revision"),
    trigger: text("trigger"),
    content: text("content"),
    tokenCount: integer("token_count"),
    replacedTokenCount: integer("replaced_token_count"),
    turnsCovered: integer("turns_covered"),
    producedBy: text("produced_by"),
    createdAt: epoch("created_at"),
  },
  {
    indexes: [{ name: "ix_session_summaries_session_id", properties: ["sessionId"] }],
    uniques: [{ name: "uq_session_summaries_revision", properties: ["sessionId", "timelineId", "revision"] }],
  },
);

/** The rating fields every feedback record has, as fresh properties for each feedback table. */
const rating = (): Record<string, Record<string, unknown>> => ({
  reviewedBy: text("reviewed_by", { primary: true }),
  rating: integer("rating"),
  trust: text("trust"),
  surface: text("surface"),
  comment: nullableText("comment"),
  createdAt: epoch("created_at"),
  updatedAt: epoch("updated_at"),
});

/** A rating is 1, 2 or 3 (`SessionRating`): the database says so too. */
const ratingCheck = (name: string): Record<string, unknown> => ({ checks: [{ name, expression: "rating in (1, 2, 3)" }] });

export const SessionTurnFeedbackEntity: EntitySchema<any> = table(
  "SessionTurnFeedback",
  "session_turn_feedback",
  {
    turnId: reference(() => SessionTurnEntity, "turn_id", { primary: true }),
    ...rating(),
  },
  ratingCheck("ck_session_turn_feedback_rating"),
);

export const SessionMessageFeedbackEntity: EntitySchema<any> = table(
  "SessionMessageFeedback",
  "session_message_feedback",
  {
    turnId: text("turn_id", { primary: true }),
    messageId: text("message_id", { primary: true }),
    // the foreign key onto the message the rating is about (shares turn_id and message_id: no column of its own)
    fk_message: constraint(() => SessionMessageEntity, ["turn_id", "message_id"], ["turn_id", "id"]),
    ...rating(),
  },
  ratingCheck("ck_session_message_feedback_rating"),
);

// What each generated message used and cost: a ledger with no foreign keys (what was spent stays spent when a session goes).
export const SessionMessageUsageEntity: EntitySchema<any> = table(
  "SessionMessageUsage",
  "session_message_usage",
  {
    turnId: text("turn_id", { primary: true }),
    messageId: text("message_id", { primary: true }),
    tenant: text("tenant"),
    sessionId: text("session_id"),
    purpose: text("purpose"),
    step: integer("step"),
    node: nullableText("node"),
    provider: nullableText("provider"),
    model: text("model"),
    stopReason: nullableText("stop_reason"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cacheReadTokens: integer("cache_read_tokens"),
    cacheWriteTokens: integer("cache_write_tokens"),
    latencyMs: integer("latency_ms", { nullable: true }),
    costUsd: nullableText("cost_usd"),
    priced: flag("priced"),
    at: epoch("at", { nullable: false }),
    createdAt: epoch("created_at"),
  },
  {
    indexes: [
      { name: "ix_session_message_usage_session", properties: ["sessionId"] },
      { name: "ix_session_message_usage_tenant_at", properties: ["tenant", "at"] },
    ],
  },
);

export const SessionUsageItemEntity: EntitySchema<any> = table("SessionUsageItem", "session_usage_items", {
  turnId: text("turn_id", { primary: true }),
  messageId: text("message_id", { primary: true }),
  seq: integer("seq", { primary: true }),
  kind: text("kind"),
  quantity: text("quantity"),
  unit: text("unit"),
  detail: nullableText("detail"),
  partIndex: integer("part_index", { nullable: true }),
  priceId: nullableText("price_id"),
  costUsd: nullableText("cost_usd"),
});

// What each generated message's request was made of: beside the usage ledger, in a table of its own so a store made before it gets it
// from `createSchema` (which adds missing tables, never columns). No foreign keys, like the ledger.
export const SessionMessageContextEntity: EntitySchema<any> = table(
  "SessionMessageContext",
  "session_message_context",
  {
    turnId: text("turn_id", { primary: true }),
    messageId: text("message_id", { primary: true }),
    tenant: text("tenant"),
    sessionId: text("session_id"),
    purpose: text("purpose"),
    step: integer("step"),
    model: text("model"),
    reported: flag("reported"),
    inputTokens: integer("input_tokens"),
    estimatedTokens: integer("estimated_tokens"),
    outputTokens: integer("output_tokens"),
    inputCostUsd: nullableText("input_cost_usd"),
    outputCostUsd: nullableText("output_cost_usd"),
    components: json("components"),
    at: epoch("at", { nullable: false }),
    createdAt: epoch("created_at"),
  },
  { indexes: [{ name: "ix_session_message_context_session", properties: ["sessionId"] }] },
);

//** This group's entities, in the order `createSchema` may make them. */
export const RECORDS_ENTITIES: readonly EntitySchema<any>[] = [
  SessionMessageEntity,
  SessionTurnTraceEntity,
  SessionAppliedEventEntity,
  SessionToolCallEntity,
  SessionTurnSummaryEntity,
  SessionSummaryEntity,
  SessionTurnFeedbackEntity,
  SessionMessageFeedbackEntity,
  SessionMessageUsageEntity,
  SessionUsageItemEntity,
  SessionMessageContextEntity,
];

/** A record's fields, from its `newX` factory, with the entity that stores it. */
export const RECORDS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  SessionMessage: { entity: SessionMessageEntity, fields: ["turnId", "id", "sequence", "message", "createdAt"] },
  SessionTurnTrace: {
    entity: SessionTurnTraceEntity,
    fields: Object.keys(newSessionTurnTrace({ sessionId: "s", turnId: "t", blobRef: "b" })),
  },
  SessionAppliedEvent: { entity: SessionAppliedEventEntity, fields: ["turnId", "seq", "kind", "appliedAt"] },
  SessionToolCall: {
    entity: SessionToolCallEntity,
    fields: ["turnId", "callId", "toolUseId", "state", "deadline", "repairOf", "parkedToken", "call"],
  },
  SessionTurnSummary: {
    entity: SessionTurnSummaryEntity,
    fields: Object.keys(newSessionTurnSummary({ turnId: "t", timelineId: "l", sessionId: "s", tenant: "t", content: "c", producedBy: "p" })),
  },
  SessionSummary: {
    entity: SessionSummaryEntity,
    fields: Object.keys(
      newSessionSummary({
        sessionId: "s",
        timelineId: "l",
        throughTurnId: "t",
        revision: 1,
        trigger: "auto" as never,
        content: "c",
        producedBy: "p",
      }),
    ),
  },
  SessionTurnFeedback: {
    entity: SessionTurnFeedbackEntity,
    fields: ["turnId", "reviewedBy", "rating", "trust", "surface", "comment", "createdAt", "updatedAt"],
  },
  SessionMessageContext: {
    entity: SessionMessageContextEntity,
    fields: Object.keys(newSessionMessageContext({ turnId: "t", messageId: "m", tenant: "t", sessionId: "s", purpose: "turn", step: 1, model: "m", at: new Date(0) })),
  },
  SessionMessageFeedback: {
    entity: SessionMessageFeedbackEntity,
    fields: ["turnId", "messageId", "reviewedBy", "rating", "trust", "surface", "comment", "createdAt", "updatedAt"],
  },
};
