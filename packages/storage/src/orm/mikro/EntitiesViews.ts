
import type { EntitySchema } from "@mikro-orm/core";

import { newSessionView } from "@agent-harness/sessions";
import { type RecordEntity, epoch, table, text } from "./Columns";

export const SessionViewEntity: EntitySchema<any> = table(
  "SessionView",
  "session_views",
  {
    tenant: text("tenant", { primary: true }),
    sessionId: text("session_id", { primary: true }),
    viewerId: text("viewer_id", { primary: true }),
    viewedAt: epoch("viewed_at", { nullable: false }),
  },
  { indexes: [{ name: "ix_session_views_session", properties: ["sessionId"] }] },
);

export const VIEWS_ENTITIES: readonly EntitySchema<any>[] = [SessionViewEntity];

export const VIEWS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  SessionView: { entity: SessionViewEntity, fields: Object.keys(newSessionView({ tenant: "t", sessionId: "s", viewerId: "v", viewedAt: new Date(0) })) },
};
