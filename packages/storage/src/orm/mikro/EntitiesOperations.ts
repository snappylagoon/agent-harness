/**
 * The mikro adapter's schema, part: the run record (`session_operation_runs`, one row per run; `session_operation_attempts`, one
 * row per executor attempt). Same rules as `EntitiesCore.ts`: one `EntitySchema` per table (`Columns.ts`), property for property
 * the record's fields (`sessions/records/OperationRun.ts`).
 *
 * No foreign keys: a run names its session, timeline and turn as plain text, like the usage ledger, so the history can be read
 * after a branch is removed; `MikroSessionRepository.delete` removes a deleted session's runs by name.
 */

import type { EntitySchema } from "@mikro-orm/core";

import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core";
import { newSessionOperationAttempt, newSessionOperationRun } from "@agent-harness/sessions";
import { type RecordEntity, epoch, flag, integer, json, nullableText, table, text } from "./Columns";

export const SessionOperationRunEntity: EntitySchema<any> = table(
  "SessionOperationRun",
  "session_operation_runs",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    sessionId: text("session_id"),
    timelineId: text("timeline_id"),
    turnId: nullableText("turn_id"),
    aspect: text("aspect"),
    operation: text("operation"),
    trigger: text("trigger"),
    status: text("status"),
    skipReason: nullableText("skip_reason"),
    result: json("result", { nullable: true }),
    refs: json("refs"),
    supersedesRunId: nullableText("supersedes_run_id"),
    settingsDigest: text("settings_digest"),
    inputDigest: text("input_digest"),
    decidedBy: text("decided_by"),
    startedAt: epoch("started_at", { nullable: false }),
    finishedAt: epoch("finished_at"),
  },
  {
    indexes: [
      { name: "ix_session_operation_runs_session_aspect", properties: ["sessionId", "aspect", "startedAt"] },
      { name: "ix_session_operation_runs_session_turn", properties: ["sessionId", "turnId"] },
      { name: "ix_session_operation_runs_operation_status", properties: ["operation", "status"] },
      { name: "ix_session_operation_runs_supersedes", properties: ["supersedesRunId"] },
    ],
  },
);

export const SessionOperationAttemptEntity: EntitySchema<any> = table(
  "SessionOperationAttempt",
  "session_operation_attempts",
  {
    runId: text("run_id", { primary: true }),
    n: integer("n", { primary: true }),
    endpoint: text("endpoint"),
    model: text("model"),
    provider: nullableText("provider"),
    status: text("status"),
    confidence: { type: "double", fieldName: "confidence", nullable: true },
    errorType: nullableText("error_type"),
    usage: json("usage"),
    latencyMs: integer("latency_ms", { nullable: true }),
    generationId: nullableText("generation_id"),
    shadow: flag("shadow"),
    features: json("features", { nullable: true }),
    calibration: nullableText("calibration"),
  },
  { indexes: [{ name: "ix_session_operation_attempts_run", properties: ["runId"] }] },
);

export const OPERATIONS_ENTITIES: readonly EntitySchema<any>[] = [SessionOperationRunEntity, SessionOperationAttemptEntity];

/** A record's fields, from its `newX` factory, with the entity that stores it. */
export const OPERATIONS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  SessionOperationRun: {
    entity: SessionOperationRunEntity,
    fields: Object.keys(
      newSessionOperationRun({
        id: "run_1",
        tenant: "t",
        sessionId: "s",
        timelineId: "l",
        aspect: "title",
        operation: OPERATIONS["title.generate"].id,
        trigger: "turn",
        status: "ok",
        settingsDigest: "d",
        inputDigest: "d",
        startedAt: new Date(0),
      }),
    ),
  },
  SessionOperationAttempt: {
    entity: SessionOperationAttemptEntity,
    fields: Object.keys(newSessionOperationAttempt({ runId: "run_1", n: 1, endpoint: ENDPOINT_KINDS.Chat, model: "m", status: "ok" })),
  },
};
