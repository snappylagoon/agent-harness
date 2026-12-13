import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id, Timestamp } from "../wire/Primitives";
import { TopicPattern } from "./Events";

// Outbound webhooks (docs/EVENT_BUS.md): a subscription is a URL and the topic patterns it wants; each matching event is POSTed signed with the subscription's secret.

const str = z.string();
const int = z.number().int();

/** The state of one delivery attempt row, as the wire spells it. */
export const WebhookDeliveryStatus = { Pending: "pending", Delivered: "delivered", Failed: "failed", Dead: "dead" } as const;
export type WebhookDeliveryStatusName = (typeof WebhookDeliveryStatus)[keyof typeof WebhookDeliveryStatus];

const eventTypes = z.array(TopicPattern).min(1).max(32);
const webhookId = Id.meta({ description: "The subscription's id" });

export const WebhookSubscription = z.object({
  id: Id,
  url: str,
  event_types: z.array(str),
  secret_ref: str.meta({ description: "A reference to the signing secret (`secret:db:NAME`), never the secret" }),
  enabled: z.boolean(),
  disabled_reason: str.nullable().meta({ description: "Why the host switched it off (repeated failures); null when it is on or was switched off by hand" }),
  created_at: Timestamp,
});

export const WebhookDelivery = z.object({
  id: Id,
  subscription_id: Id,
  event_seq: int,
  event_id: Id,
  attempt: int,
  status: z.enum([WebhookDeliveryStatus.Pending, WebhookDeliveryStatus.Delivered, WebhookDeliveryStatus.Failed, WebhookDeliveryStatus.Dead]),
  status_code: int.nullable(),
  duration_ms: int.nullable(),
  error: str.nullable(),
  next_attempt_at: Timestamp.nullable(),
  created_at: Timestamp,
});

export const InboundHook = z.object({
  name: str,
  event_type: str.meta({ description: "The type of the event a delivery publishes (`external.<name>.received`)" }),
  secret_ref: str.meta({ description: "A reference to the signing secret (`secret:db:NAME`), never the secret" }),
  enabled: z.boolean(),
  created_at: Timestamp,
});

const hookName = str.min(1).max(64).meta({ description: "The hook's name: lower case letters, digits, '_' and '-' (the route is `POST /api/v1/hooks/<name>`)" });

export const webhooks = methodsOf([
  defineMethod({
    method: "webhooks.create",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/webhooks`, status: 200 },
    summary: "Subscribe a URL to the events whose type matches the patterns; the signing secret is in the answer once and never again",
    params: z.strictObject({ url: str.min(1), event_types: eventTypes, enabled: z.boolean().optional() }),
    result: z.object({ subscription: WebhookSubscription, secret: str }),
    errors: ["webhook_url_invalid"],
    scope: Scope.WebhooksWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "webhooks.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/webhooks`, status: 200 },
    summary: "The webhook subscriptions, oldest first",
    params: z.strictObject({}),
    result: z.object({ subscriptions: z.array(WebhookSubscription) }),
    errors: [],
    scope: Scope.WebhooksRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "webhooks.update",
    transport: "rest",
    rest: { verb: "PATCH", route: `${HARNESS_PREFIX}/webhooks/{id}`, status: 200 },
    summary: "Change the URL, the patterns or whether a subscription is on; switching it on clears the reason the host gave for switching it off",
    params: z.strictObject({ id: webhookId, url: str.min(1).optional(), event_types: eventTypes.optional(), enabled: z.boolean().optional() }),
    result: z.object({ subscription: WebhookSubscription }),
    errors: ["webhook_not_found", "webhook_url_invalid"],
    scope: Scope.WebhooksWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "webhooks.delete",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/webhooks/{id}`, status: 200 },
    summary: "Remove a subscription, its secret and its delivery history",
    params: z.strictObject({ id: webhookId }),
    result: z.object({}),
    errors: ["webhook_not_found"],
    scope: Scope.WebhooksWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "webhooks.test",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/webhooks/{id}/test`, status: 200 },
    summary: "Send a signed `webhook.test` ping to the subscription and answer the delivery row",
    params: z.strictObject({ id: webhookId }),
    result: z.object({ delivery: WebhookDelivery }),
    errors: ["webhook_not_found"],
    scope: Scope.WebhooksWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "webhooks.deliveries",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/webhooks/{id}/deliveries`, status: 200 },
    summary: "The delivery attempts of a subscription, newest first",
    params: z.strictObject({ id: webhookId, after: str.optional().meta({ description: "The `next` of the previous page" }), limit: int.min(1).max(200).optional() }),
    result: z.object({ deliveries: z.array(WebhookDelivery), next: str.optional() }),
    errors: ["webhook_not_found"],
    scope: Scope.WebhooksRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "webhooks.inbound_create",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/webhooks/inbound`, status: 200 },
    summary: "Open an inbound hook: `POST /api/v1/hooks/<name>` with a signed body publishes `external.<name>.received`; the signing secret is in the answer once",
    params: z.strictObject({ name: hookName, enabled: z.boolean().optional() }),
    result: z.object({ hook: InboundHook, secret: str }),
    errors: ["inbound_hook_invalid", "inbound_hook_exists"],
    scope: Scope.WebhooksWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "webhooks.inbound_list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/webhooks/inbound`, status: 200 },
    summary: "The inbound hooks, oldest first",
    params: z.strictObject({}),
    result: z.object({ hooks: z.array(InboundHook) }),
    errors: [],
    scope: Scope.WebhooksRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "webhooks.inbound_delete",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/webhooks/inbound/{name}`, status: 200 },
    summary: "Close an inbound hook and delete its secret and its remembered delivery ids",
    params: z.strictObject({ name: hookName }),
    result: z.object({}),
    errors: ["inbound_hook_not_found"],
    scope: Scope.WebhooksWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
