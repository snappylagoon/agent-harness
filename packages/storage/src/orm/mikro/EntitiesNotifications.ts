/** The mikro adapter's schema, part: the notification inbox (`notifications`). */

import type { EntitySchema } from "@mikro-orm/core";

import { type RecordEntity, epoch, nullableText, table, text } from "./Columns";

export const NotificationEntity: EntitySchema<any> = table(
  "Notification",
  "notifications",
  {
    id: text("id", { primary: true }),
    kind: text("kind"),
    sessionId: nullableText("session_id"),
    subject: text("subject"),
    createdAt: epoch("created_at", { nullable: false }),
    seenAt: epoch("seen_at"),
    dismissedAt: epoch("dismissed_at"),
  },
  { indexes: [{ name: "ix_notifications_kind_subject", properties: ["kind", "subject"] }, { name: "ix_notifications_created", properties: ["createdAt"] }] },
);

/** This group's entities, in the order `createSchema` may make them. */
export const NOTIFICATIONS_ENTITIES: readonly EntitySchema<any>[] = [NotificationEntity];

export const NOTIFICATIONS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  Notification: { entity: NotificationEntity, fields: ["id", "kind", "sessionId", "subject", "createdAt", "seenAt", "dismissedAt"] },
};
