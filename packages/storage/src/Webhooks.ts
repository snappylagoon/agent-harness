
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
  secretRef: string;
  enabled: boolean;
  disabledReason: string | null;
  firstFailureAt: string | null;
  createdAt: string;
};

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
  before?: string;
  limit: number;
};

export type InboundHookRecord = {
  name: string;
  secretRef: string;
  eventType: string;
  enabled: boolean;
  createdAt: string;
};

export type InboundHookPatch = Partial<Omit<InboundHookRecord, "name" | "createdAt">>;

export interface IWebhookStore {
  createSubscription(record: WebhookSubscriptionRecord): Promise<void>;
  getSubscription(id: string): Promise<WebhookSubscriptionRecord | null>;
  listSubscriptions(tenant?: string): Promise<WebhookSubscriptionRecord[]>;
  updateSubscription(id: string, patch: WebhookSubscriptionPatch): Promise<boolean>;
  deleteSubscription(id: string): Promise<boolean>;

  addDelivery(record: WebhookDeliveryRecord): Promise<void>;
  updateDelivery(id: string, patch: WebhookDeliveryPatch): Promise<boolean>;
  listDeliveries(subscriptionId: string, page: WebhookDeliveryPage): Promise<WebhookDeliveryRecord[]>;
  trimDeliveries(subscriptionId: string, keep: number): Promise<number>;

  createInboundHook(record: InboundHookRecord): Promise<void>;
  getInboundHook(name: string): Promise<InboundHookRecord | null>;
  listInboundHooks(): Promise<InboundHookRecord[]>;
  updateInboundHook(name: string, patch: InboundHookPatch): Promise<boolean>;
  deleteInboundHook(name: string): Promise<boolean>;

  markSeen(hook: string, webhookId: string, expiresAt: string, now: string): Promise<boolean>;
  purgeSeen(now: string): Promise<number>;
}
