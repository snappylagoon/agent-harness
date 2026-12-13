/** The mikro adapter's schema, part: outbound webhooks (`webhook_subscriptions`, `webhook_deliveries`). */

import type { EntitySchema } from "@mikro-orm/core";

import { type RecordEntity, flag, integer, json, nullableText, table, text } from "./Columns";

export const WebhookSubscriptionEntity: EntitySchema<any> = table("WebhookSubscription", "webhook_subscriptions", {
  id: text("id", { primary: true }),
  tenant: text("tenant"),
  url: text("url"),
  eventTypes: json("event_types"),
  secretRef: text("secret_ref"),
  enabled: flag("enabled"),
  disabledReason: nullableText("disabled_reason"),
  firstFailureAt: nullableText("first_failure_at"),
  createdAt: text("created_at"),
});

export const WebhookDeliveryEntity: EntitySchema<any> = table(
  "WebhookDelivery",
  "webhook_deliveries",
  {
    id: text("id", { primary: true }),
    subscriptionId: text("subscription_id"),
    eventSeq: integer("event_seq"),
    eventId: text("event_id"),
    attempt: integer("attempt"),
    status: text("status"),
    statusCode: integer("status_code", { nullable: true }),
    durationMs: integer("duration_ms", { nullable: true }),
    error: nullableText("error"),
    nextAttemptAt: nullableText("next_attempt_at"),
    createdAt: text("created_at"),
  },
  { indexes: [{ name: "ix_webhook_deliveries_subscription", properties: ["subscriptionId", "createdAt"] }] },
);

export const WebhookInboundHookEntity: EntitySchema<any> = table("WebhookInboundHook", "webhook_inbound_hooks", {
  name: text("name", { primary: true }),
  secretRef: text("secret_ref"),
  eventType: text("event_type"),
  enabled: flag("enabled"),
  createdAt: text("created_at"),
});

export const WebhookSeenIdEntity: EntitySchema<any> = table(
  "WebhookSeenId",
  "webhook_seen_ids",
  {
    id: text("id", { primary: true }),
    hook: text("hook"),
    webhookId: text("webhook_id"),
    seenAt: text("seen_at"),
    expiresAt: text("expires_at"),
  },
  {
    uniques: [{ name: "uq_webhook_seen_ids_hook_id", properties: ["hook", "webhookId"] }],
    indexes: [{ name: "ix_webhook_seen_ids_expires", properties: ["expiresAt"] }],
  },
);

/** This group's entities, in the order `createSchema` may make them. */
export const WEBHOOKS_ENTITIES: readonly EntitySchema<any>[] = [WebhookSubscriptionEntity, WebhookDeliveryEntity, WebhookInboundHookEntity, WebhookSeenIdEntity];

/** The records are plain types (`Webhooks.ts` of the port), so their fields are listed here. */
export const WEBHOOKS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  WebhookSubscription: {
    entity: WebhookSubscriptionEntity,
    fields: ["id", "tenant", "url", "eventTypes", "secretRef", "enabled", "disabledReason", "firstFailureAt", "createdAt"],
  },
  WebhookInboundHook: { entity: WebhookInboundHookEntity, fields: ["name", "secretRef", "eventType", "enabled", "createdAt"] },
  WebhookSeenId: { entity: WebhookSeenIdEntity, fields: ["id", "hook", "webhookId", "seenAt", "expiresAt"] },
  WebhookDelivery: {
    entity: WebhookDeliveryEntity,
    fields: ["id", "subscriptionId", "eventSeq", "eventId", "attempt", "status", "statusCode", "durationMs", "error", "nextAttemptAt", "createdAt"],
  },
};
