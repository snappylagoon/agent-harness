import type { EntitySchema } from "@mikro-orm/core";
import { type RecordEntity, epoch, integer, json, nullableText, table, text } from "./Columns";

export const AgentTimerEntity: EntitySchema<any> = table(
  "AgentTimer",
  "agent_timers",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    sessionId: text("session_id"),
    name: text("name"),
    schedule: json("schedule"),
    template: text("template"),
    tools: json("tools"),
    access: text("access"),
    state: text("state"),
    nextDueAt: epoch("next_due_at"),
    lastFiredAt: epoch("last_fired_at"),
    fireCount: integer("fire_count"),
    failures: integer("failures"),
    error: nullableText("error"),
    createdBy: text("created_by"),
    createdAt: epoch("created_at", { nullable: false }),
    updatedAt: epoch("updated_at", { nullable: false }),
  },
  {
    indexes: [
      { name: "ix_agent_timers_due", properties: ["state", "nextDueAt"] },
      { name: "ix_agent_timers_session", properties: ["tenant", "sessionId", "state"] },
    ],
  },
);

export const TIMERS_ENTITIES: readonly EntitySchema<any>[] = [AgentTimerEntity];

export const TIMERS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  Timer: {
    entity: AgentTimerEntity,
    fields: ["id", "tenant", "sessionId", "name", "schedule", "template", "tools", "access", "state", "nextDueAt", "lastFiredAt", "fireCount", "failures", "error", "createdBy", "createdAt", "updatedAt"],
  },
};
