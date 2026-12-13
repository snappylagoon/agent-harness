/**
 * The mikro adapter's schema, part: the binding of sessions to agents. A table of its own, so `createSchema` adds it to an existing
 * store (it adds tables, never columns). No foreign key to `sessions` (the catalog is files; `SessionRepository.delete` removes a
 * session's rows). The partial unique index holds at most one active `primary` row per session on libSQL, SQLite and PostgreSQL.
 */

import type { EntitySchema } from "@mikro-orm/core";

import { newSessionAgent } from "@agent-harness/sessions";
import { type RecordEntity, epoch, json, nullableText, partialUnique, table, text } from "./Columns";

export const SessionAgentEntity: EntitySchema<any> = table(
  "SessionAgent",
  "session_agents",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    sessionId: text("session_id"),
    agentId: text("agent_id"),
    agentRevision: text("agent_revision"),
    role: text("role"),
    definitionSnapshot: json("definition_snapshot"),
    boundAt: epoch("bound_at"),
    boundBy: nullableText("bound_by"),
    endedAt: epoch("ended_at"),
  },
  {
    indexes: [
      { name: "ix_session_agents_session", properties: ["tenant", "sessionId"] },
      partialUnique("ux_session_agents_active_primary", "session_agents", "\"session_id\"", "role = 'primary' and ended_at is null"),
    ],
  },
);

/** This group's entities, in the order `createSchema` may make them. */
export const AGENTS_ENTITIES: readonly EntitySchema<any>[] = [SessionAgentEntity];

/** A record's fields, from its `newX` factory, with the entity that stores it. */
export const AGENTS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  SessionAgent: {
    entity: SessionAgentEntity,
    fields: Object.keys(newSessionAgent({ tenant: "t", sessionId: "s", agentId: "a", agentRevision: "r", definitionSnapshot: { definition: {} as never, instructions: "", skills: [] } })),
  },
};
