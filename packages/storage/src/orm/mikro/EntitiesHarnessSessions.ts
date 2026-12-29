import type { EntitySchema } from "@mikro-orm/core";
import { type RecordEntity, epoch, nullableText, reference, table, text } from "./Columns";
import { SessionEntity, SessionTimelineEntity } from "./EntitiesCore";

export const HarnessSessionEntity: EntitySchema<any> = table(
  "HarnessSession",
  "harness_sessions",
  {
    tenant: text("tenant", { primary: true }),
    sessionId: reference(() => SessionEntity, "session_id", { primary: true }),
    timelineId: reference(() => SessionTimelineEntity, "timeline_id", { primary: true, deleteRule: "cascade" }),
    harnessId: text("harness_id", { primary: true }),
    nativeSessionId: text("native_session_id"),
    cwd: text("cwd"),
    coveredThroughMessageId: nullableText("covered_through_message_id"),
    createdAt: epoch("created_at", { nullable: false }),
    updatedAt: epoch("updated_at", { nullable: false }),
  },
  { indexes: [{ name: "ix_harness_sessions_session", properties: ["sessionId"] }, { name: "ix_harness_sessions_timeline", properties: ["timelineId"] }] },
);

export const HARNESS_SESSION_ENTITIES: readonly EntitySchema<any>[] = [HarnessSessionEntity];
export const HARNESS_SESSION_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  HarnessSession: { entity: HarnessSessionEntity, fields: ["tenant", "sessionId", "timelineId", "harnessId", "nativeSessionId", "cwd", "coveredThroughMessageId", "createdAt", "updatedAt"] },
};
