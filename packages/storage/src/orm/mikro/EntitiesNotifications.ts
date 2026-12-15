/** The mikro adapter's schema, part: the notification inbox (`notifications`, `notification_recipients`, `notification_preferences`). */

import type { EntitySchema } from "@mikro-orm/core";

import { type RecordEntity, epoch, flag, nullableText, table, text } from "./Columns";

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

// A table of its own: who a notification is for and that person's seen and dismissed state. No foreign keys: lineage, not integrity.
export const NotificationRecipientEntity: EntitySchema<any> = table(
  "NotificationRecipient",
  "notification_recipients",
  {
    notificationId: text("notification_id", { primary: true }),
    personId: text("person_id", { primary: true }),
    seenAt: epoch("seen_at"),
    dismissedAt: epoch("dismissed_at"),
  },
  { indexes: [{ name: "ix_notification_recipients_person_seen", properties: ["personId", "seenAt"] }] },
);

// A table of its own: one person's choice per (kind, channel). A missing row means the default.
export const NotificationPreferenceEntity: EntitySchema<any> = table("NotificationPreference", "notification_preferences", {
  personId: text("person_id", { primary: true }),
  kind: text("kind", { primary: true }),
  channel: text("channel", { primary: true }),
  enabled: flag("enabled"),
});

/** This group's entities, in the order `createSchema` may make them. */
export const NOTIFICATIONS_ENTITIES: readonly EntitySchema<any>[] = [NotificationEntity, NotificationRecipientEntity, NotificationPreferenceEntity];

export const NOTIFICATIONS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  Notification: { entity: NotificationEntity, fields: ["id", "kind", "sessionId", "subject", "createdAt", "seenAt", "dismissedAt"] },
  NotificationRecipient: { entity: NotificationRecipientEntity, fields: ["notificationId", "personId", "seenAt", "dismissedAt"] },
  NotificationPreference: { entity: NotificationPreferenceEntity, fields: ["personId", "kind", "channel", "enabled"] },
};
