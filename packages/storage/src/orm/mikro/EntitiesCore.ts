/**
 * The mikro adapter's schema: one `EntitySchema` per table, no decorators and no entity classes.
 *
 * One entity per table, property for property the record's fields: this is the schema, the only one. An entity here is only a description: the repositories never hold one. Records stay plain
 * objects, written with `em.insert` / `em.nativeUpdate` and read with `disableIdentityMap`, copied to plain objects (`Unit.ts`).
 *
 * This file: the core tables (session types and their settings, sessions, timelines, turns, jobs). The other groups are
 * `EntitiesRecords.ts` (messages, tool calls, feedback, events, summaries, traces, usage), `EntitiesMemory.ts` and
 * `EntitiesAsks.ts` (settings, requests, approval asks); `Entities.ts` puts them together. The composite foreign keys onto
 * `prompts` are not declared: there is no `prompts` table (docs/STORAGE.md, "Composite foreign keys").
 *
 * The check that a record and its table agree is a runtime one
 * (`ENTITY_OF_RECORD`, and the mikro feature's "every field of a record is a property of its entity"), because an
 * `EntitySchema` is a runtime value.
 */

import { hotIndexesFor } from "./Indexes";
import type { EntitySchema } from "@mikro-orm/core";

import {
  SessionRuntimeSchema,
  newSession,
  newSessionJob,
  newSessionTimeline,
  newSessionType,
  newSessionSettings,
  newSessionTypeSettings,
  newSessionTurn,
} from "@agent-harness/sessions";
import { type RecordEntity, epoch, flag, integer, json, layer, nullableText, partialUnique, reference, table, text, typedJson } from "./Columns";

export const SessionTypeEntity: EntitySchema<any> = table("SessionType", "session_types", {
  code: text("code", { primary: true }),
  name: text("name"),
  description: nullableText("description"),
  active: flag("active"),
  ownerTenant: nullableText("owner_tenant"),
});

export const SessionTypeSettingsEntity: EntitySchema<any> = table("SessionTypeSettings", "session_type_settings", {
  sessionType: reference(() => SessionTypeEntity, "session_type", { primary: true }),
  version: integer("version", { primary: true }),
  runtime: typedJson(SessionRuntimeSchema, "runtime", { nullable: true }),
  ...layer(),
});

// A session's own layer over its type's. A table of its own, not a column of `sessions`: `createSchema` adds missing tables to an
// existing store and never columns. No foreign key, like the usage ledger: deleting a session deletes its rows (`SessionRepository.delete`).
export const SessionSettingsEntity: EntitySchema<any> = table("SessionSettings", "session_settings", {
  sessionId: text("session_id", { primary: true }),
  version: integer("version", { primary: true }),
  ...layer(),
});

export const SessionEntity: EntitySchema<any> = table(
  "Session",
  "sessions",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    agentRef: text("agent_ref"),
    sessionType: reference(() => SessionTypeEntity, "session_type"),
    // sessions, timelines and turns point at one another
    activeTimelineId: reference(() => SessionTimelineEntity, "active_timeline_id", { nullable: true }),
    ownerId: text("owner_id"),
    title: nullableText("title"),
    titleRunId: nullableText("title_run_id"),
    state: text("state"),
    forkedFromSessionId: reference(() => SessionEntity, "forked_from_session_id", { nullable: true }),
    forkedFromTurnId: reference(() => SessionTurnEntity, "forked_from_turn_id", { nullable: true }),
    trigger: text("trigger"),
    source: nullableText("source"),
    // lineage, not integrity: no foreign key
    parentSessionId: nullableText("parent_session_id"),
    parentTurnId: nullableText("parent_turn_id"),
    parentCallId: nullableText("parent_call_id"),
    labels: json("labels"),
    idempotencyKey: nullableText("idempotency_key"),
    teamRef: nullableText("team_ref"),
    createdAt: epoch("created_at"),
    updatedAt: epoch("updated_at"),
  },
  {
    indexes: [
      ...hotIndexesFor("sessions"),
      { name: "ix_sessions_trigger_source", properties: ["trigger", "source"] },
      { name: "ix_sessions_tenant_agent", properties: ["tenant", "agentRef"] },
      { name: "ix_sessions_tenant_owner", properties: ["tenant", "ownerId"] },
      { name: "ix_sessions_parent", properties: ["parentSessionId"] },
      partialUnique("ux_sessions_idempotency", "sessions", "\"tenant\", \"trigger\", coalesce(\"source\", ''), \"idempotency_key\"", "idempotency_key is not null"),
    ],
  },
);

export const SessionTimelineEntity: EntitySchema<any> = table(
  "SessionTimeline",
  "session_timelines",
  {
    id: text("id", { primary: true }),
    sessionId: reference(() => SessionEntity, "session_id"),
    parentTimelineId: reference(() => SessionTimelineEntity, "parent_timeline_id", { nullable: true }),
    branchedFromTurnId: reference(() => SessionTurnEntity, "branched_from_turn_id", { nullable: true }),
    branchReason: text("branch_reason"),
    createdBy: nullableText("created_by"),
    createdAt: epoch("created_at"),
  },
  { indexes: [{ name: "ix_session_timelines_session_id", properties: ["sessionId"] }] },
);

export const SessionTurnEntity: EntitySchema<any> = table(
  "SessionTurn",
  "session_turns",
  {
    id: text("id", { primary: true }),
    sessionId: reference(() => SessionEntity, "session_id"),
    originTimelineId: reference(() => SessionTimelineEntity, "origin_timeline_id"),
    parentTurnId: reference(() => SessionTurnEntity, "parent_turn_id", { nullable: true }),
    originTurnId: reference(() => SessionTurnEntity, "origin_turn_id", { nullable: true }),
    continuesTurnId: nullableText("continues_turn_id"),
    trigger: nullableText("trigger"),
    jobId: nullableText("job_id"),
    depth: integer("depth"),
    agentRevision: nullableText("agent_revision"),
    tenant: text("tenant"),
    externalRef: nullableText("external_ref"),
    executedIn: text("executed_in"),
    state: text("state"),
    resumeState: nullableText("resume_state"),
    suspendedAt: epoch("suspended_at"),
    suspension: json("suspension"),
    resolutions: json("resolutions"),
    deadlineAt: epoch("deadline_at"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cacheReadTokens: integer("cache_read_tokens"),
    cacheWriteTokens: integer("cache_write_tokens"),
    stepsCount: integer("steps_count"),
    toolCallsCount: integer("tool_calls_count"),
    durationMs: integer("duration_ms"),
    waitedMs: integer("waited_ms"),
    costUsd: nullableText("cost_usd"),
    unpricedMessages: integer("unpriced_messages"),
    startedAt: epoch("started_at"),
    endedAt: epoch("ended_at"),
    lastEventAt: epoch("last_event_at"),
    model: nullableText("model"),
    harness: nullableText("harness"),
    snapshot: json("snapshot"),
    request: json("request"),
    cancelRequestedAt: epoch("cancel_requested_at"),
    cancelReason: nullableText("cancel_reason"),
    claimedBy: nullableText("claimed_by"),
    runtimeSessionId: nullableText("runtime_session_id"),
    metadata: json("metadata"),
    errorCode: nullableText("error_code"),
    errorMessage: nullableText("error_message"),
    causeCategory: nullableText("cause_category"),
    causeCode: nullableText("cause_code"),
    causeMessage: nullableText("cause_message"),
    causeDetail: json("cause_detail", { nullable: true }),
  },
  {
    indexes: [
      ...hotIndexesFor("session_turns"),
      { name: "ix_session_turns_session_id", properties: ["sessionId"] },
      { name: "ix_session_turns_running", properties: ["state", "lastEventAt"] },
      { name: "ix_session_turns_started", properties: ["startedAt"] },
      { name: "ix_session_turns_deadline", properties: ["state", "deadlineAt"] },
      partialUnique("ux_session_turns_external_ref", "session_turns", "\"tenant\", \"external_ref\"", "external_ref is not null"),
    ],
  },
);

export const SessionTimelineTurnEntity: EntitySchema<any> = table(
  "SessionTimelineTurn",
  "session_timeline_turns",
  {
    timelineId: reference(() => SessionTimelineEntity, "timeline_id", { primary: true }),
    turnId: reference(() => SessionTurnEntity, "turn_id", { primary: true }),
    depth: integer("depth"),
  },
  { uniques: [{ name: "uq_session_timeline_turns_depth", properties: ["timelineId", "depth"] }] },
);

export const SessionJobEntity: EntitySchema<any> = table(
  "SessionJob",
  "session_jobs",
  {
    id: text("id", { primary: true }),
    sessionId: reference(() => SessionEntity, "session_id"),
    turnId: text("turn_id"),
    callId: text("call_id"),
    tool: text("tool"),
    state: text("state"),
    callerId: nullableText("caller_id"),
    output: nullableText("output"),
    error: nullableText("error"),
    childSessionId: nullableText("child_session_id"),
    startedAt: epoch("started_at", { nullable: false }),
    finishedAt: epoch("finished_at"),
    deliveredAt: epoch("delivered_at"),
    delivery: nullableText("delivery"),
    deliveredTurnId: nullableText("delivered_turn_id"),
    workerId: nullableText("worker_id"),
  },
  {
    indexes: [
      { name: "ix_session_jobs_session_id", properties: ["sessionId", "startedAt"] },
      { name: "ix_session_jobs_state", properties: ["state", "deliveredAt"] },
    ],
  },
);

/** The core entities, in the order `createSchema` may make them. */
export const CORE_ENTITIES: readonly EntitySchema<any>[] = [
  SessionTypeEntity,
  SessionTypeSettingsEntity,
  SessionSettingsEntity,
  SessionEntity,
  SessionTimelineEntity,
  SessionTurnEntity,
  SessionTimelineTurnEntity,
  SessionJobEntity,
];

/** A record's fields, from its `newX` factory, with the entity that stores it: what the mapping check compares. */
export const CORE_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  SessionType: { entity: SessionTypeEntity, fields: Object.keys(newSessionType({ code: "c", name: "n" })) },
  SessionTypeSettings: {
    entity: SessionTypeSettingsEntity,
    fields: Object.keys(newSessionTypeSettings({ config: {}, sessionType: "c", version: 1 })),
  },
  SessionSettings: { entity: SessionSettingsEntity, fields: Object.keys(newSessionSettings({ config: {}, sessionId: "s", version: 1 })) },
  Session: { entity: SessionEntity, fields: Object.keys(newSession({ agentRef: "a", sessionType: "c", ownerId: "o" })) },
  SessionTimeline: { entity: SessionTimelineEntity, fields: Object.keys(newSessionTimeline({ sessionId: "s" })) },
  SessionTurn: { entity: SessionTurnEntity, fields: Object.keys(newSessionTurn({ sessionId: "s", originTimelineId: "t", depth: 1 })) },
  SessionTimelineTurn: { entity: SessionTimelineTurnEntity, fields: ["timelineId", "turnId", "depth"] },
  SessionJob: {
    entity: SessionJobEntity,
    fields: Object.keys(newSessionJob({ sessionId: "s", turnId: "t", callId: "c", tool: "x", startedAt: new Date() })),
  },
};
