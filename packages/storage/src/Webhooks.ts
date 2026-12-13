/**
 * The outbound webhooks' storage port (types only): the `webhook_subscriptions` and `webhook_deliveries` tables
 * (docs/specs/EVENT_BUS_PLAN.md, section 3.7). Times are ISO 8601 UTC text.
 */

/** A delivery's status: the one home of the wire strings. */
export const WebhookDeliveryStatus = {
  Pending: "pending",
  Delivered: "delivered",
  Failed: "failed",
  Dead: "dead",
} as const;
export type WebhookDeliveryStatus = (typeof WebhookDeliveryStatus)[keyof typeof WebhookDeliveryStatus];

export type WebhookSubscriptionRecord = {
  id: string;
  tenant: string;
  url: string;
  eventTypes: string[];
  /** A secret reference (`secret:db:NAME`); the signing secret itself is never stored here. */
  secretRef: string;
  enabled: boolean;
  disabledReason: string | null;
  /** Start of the current unbroken run of failures (the one-day auto-disable); null while deliveries succeed. */
  firstFailureAt: string | null;
  createdAt: string;
};

/** What an attempt produced; each field is null when the attempt did not get that far (no response, no error, no retry). */
export type WebhookDeliveryOutcome = {
  statusCode: number | null;
  durationMs: number | null;
  error: string | null;
  nextAttemptAt: string | null;
};

export type WebhookDeliveryRecord = WebhookDeliveryOutcome & {
  id: string;
  subscriptionId: string;
  eventSeq: number;
  eventId: string;
  attempt: number;
  status: WebhookDeliveryStatus;
  createdAt: string;
};

export type WebhookSubscriptionPatch = Partial<Omit<WebhookSubscriptionRecord, "id" | "tenant" | "createdAt">>;
export type WebhookDeliveryPatch = Partial<Omit<WebhookDeliveryRecord, "id" | "subscriptionId" | "eventSeq" | "eventId" | "createdAt">>;

export type WebhookDeliveryPage = {
  /** Only deliveries created before this ISO time (the `created_at` of the last row of the previous page). */
  before?: string;
  limit: number;
};

/** An inbound hook (`webhook_inbound_hooks`): `POST /api/v1/hooks/<name>` publishes `eventType` once its signature checks. */
export type InboundHookRecord = {
  name: string;
  /** A secret reference (`secret:db:NAME`); the secret itself is never stored here. */
  secretRef: string;
  eventType: string;
  enabled: boolean;
  createdAt: string;
};

export type InboundHookPatch = Partial<Omit<InboundHookRecord, "name" | "createdAt">>;

export interface IWebhookStore {
  createSubscription(record: WebhookSubscriptionRecord): Promise<void>;
  getSubscription(id: string): Promise<WebhookSubscriptionRecord | null>;
  /** Oldest first; `tenant` narrows to one tenant. */
  listSubscriptions(tenant?: string): Promise<WebhookSubscriptionRecord[]>;
  updateSubscription(id: string, patch: WebhookSubscriptionPatch): Promise<boolean>;
  /** Also deletes the subscription's deliveries. */
  deleteSubscription(id: string): Promise<boolean>;

  addDelivery(record: WebhookDeliveryRecord): Promise<void>;
  updateDelivery(id: string, patch: WebhookDeliveryPatch): Promise<boolean>;
  /** Newest first (`created_at`, then `id`), at most `limit`. */
  listDeliveries(subscriptionId: string, page: WebhookDeliveryPage): Promise<WebhookDeliveryRecord[]>;
  /** Keeps the newest `keep` deliveries of the subscription; returns how many rows it removed. */
  trimDeliveries(subscriptionId: string, keep: number): Promise<number>;

  createInboundHook(record: InboundHookRecord): Promise<void>;
  getInboundHook(name: string): Promise<InboundHookRecord | null>;
  /** Oldest first. */
  listInboundHooks(): Promise<InboundHookRecord[]>;
  updateInboundHook(name: string, patch: InboundHookPatch): Promise<boolean>;
  /** Also deletes the hook's seen ids. */
  deleteInboundHook(name: string): Promise<boolean>;

  /**
   * Remembers `webhookId` for `hook` until `expiresAt`; atomic. False when an entry that has not expired at `now` is there
   * already (a repeat); an expired entry is replaced and gives true. Times are ISO 8601 UTC text.
   */
  markSeen(hook: string, webhookId: string, expiresAt: string, now: string): Promise<boolean>;
  /** Removes the seen ids that expired at or before `now`; returns how many. */
  purgeSeen(now: string): Promise<number>;
}
