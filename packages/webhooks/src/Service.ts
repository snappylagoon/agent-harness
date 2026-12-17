import { newId } from "@agent-harness/core";
import {
  type Bus,
  type BusEvent,
  type ConsumerFactory,
  type ConsumerHandle,
  type ConsumerOptions,
  type GapRange,
  EventType,
} from "@agent-harness/event-bus";
import {
  type IWebhookStore,
  type WebhookDeliveryRecord,
  WebhookDeliveryStatus,
  type WebhookSubscriptionRecord,
} from "@agent-harness/storage";
import { deliverOnce } from "./Deliver";
import { AUTO_DISABLE_AFTER_MS, type Random, retrySchedule, WEBHOOK_MAX_ATTEMPTS } from "./Retry";
import { generateSecret } from "./Signature";
import { assertPublicUrl, type FetchLike, guardedFetch, type Resolver } from "./UrlGuard";

export const WEBHOOK_SOURCE = "plugin:webhooks";
/** Events of this source are never delivered (the loop guard). */
export const WEBHOOK_SOURCE_PREFIX = "webhook:";
/** The type of the signed ping `test()` sends; it is not published on the bus. */
export const WEBHOOK_TEST_EVENT_TYPE = "webhook.test";
export const DEFAULT_TENANT = "default";
export const DELIVERY_LOG_KEEP = 1000;
export const DISABLED_BY_USER = "disabled_by_user";
export const DISABLED_AFTER_FAILURES = "failing_for_more_than_a_day";

/** Where the signing secrets live: the host plugs the encrypted secret store, tests a memory one. */
export type SecretPort = {
  /** Stores the value and returns its reference (`secret:db:<name>`). */
  set(name: string, value: string): Promise<string>;
  get(ref: string): Promise<string | null>;
  delete(ref: string): Promise<void>;
};

export type WebhookServiceOptions = {
  store: IWebhookStore;
  bus: Bus;
  /** `bus.consumer` bound to the bus. */
  consumer: ConsumerFactory;
  secrets: SecretPort;
  allowHttpLoopback?: boolean;
  fetch?: FetchLike;
  resolver?: Resolver;
  now?: () => number;
  random?: Random;
  /** Passed through to every consumer (tests inject `sleep`). */
  consumerOptions?: Pick<ConsumerOptions, "sleep" | "now" | "leaseMs" | "renewMs" | "onGap">;
};

export type CreateWebhook = { url: string; eventTypes: string[]; enabled?: boolean; tenant?: string };
export type UpdateWebhook = { url?: string; eventTypes?: string[]; enabled?: boolean };

export class WebhookService {
  private readonly consumers = new Map<string, ConsumerHandle>();
  private readonly now: () => number;
  private readonly send: FetchLike;
  private readonly random: Random;
  private gapWork: Promise<void> = Promise.resolve();

  constructor(private readonly options: WebhookServiceOptions) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.send = guardedFetch(options.fetch ?? ((input, init) => fetch(input, init)), this.guardOptions());
  }

  private guardOptions(): { allowHttpLoopback?: boolean; resolver?: Resolver } {
    return { allowHttpLoopback: this.options.allowHttpLoopback, resolver: this.options.resolver };
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }

  /** The secret is returned here once; only its reference is stored. */
  async create(input: CreateWebhook): Promise<{ subscription: WebhookSubscriptionRecord; secret: string }> {
    await assertPublicUrl(input.url, this.guardOptions());
    if (input.eventTypes.length === 0) {
      throw new Error("a webhook needs at least one event type");
    }
    const id = `wh_${newId()}`;
    const secret = generateSecret();
    const secretRef = await this.options.secrets.set(`webhook-${id}`, secret);
    const subscription: WebhookSubscriptionRecord = {
      id,
      tenant: input.tenant ?? DEFAULT_TENANT,
      url: input.url,
      eventTypes: input.eventTypes,
      secretRef,
      enabled: input.enabled ?? true,
      disabledReason: null,
      firstFailureAt: null,
      createdAt: this.iso(),
    };
    await this.options.store.createSubscription(subscription);
    await this.startOne(subscription);
    return { subscription, secret };
  }

  list(tenant?: string): Promise<WebhookSubscriptionRecord[]> {
    return this.options.store.listSubscriptions(tenant);
  }

  async update(id: string, input: UpdateWebhook): Promise<WebhookSubscriptionRecord | null> {
    const current = await this.options.store.getSubscription(id);
    if (!current) {
      return null;
    }
    if (input.url !== undefined) {
      await assertPublicUrl(input.url, this.guardOptions());
    }
    if (input.eventTypes?.length === 0) {
      throw new Error("a webhook needs at least one event type");
    }
    const patch: Partial<WebhookSubscriptionRecord> = {};
    if (input.url !== undefined) {
      patch.url = input.url;
    }
    if (input.eventTypes !== undefined) {
      patch.eventTypes = input.eventTypes;
    }
    if (input.enabled === true) {
      Object.assign(patch, { enabled: true, disabledReason: null, firstFailureAt: null });
    } else if (input.enabled === false) {
      Object.assign(patch, { enabled: false, disabledReason: DISABLED_BY_USER });
    }
    await this.options.store.updateSubscription(id, patch);
    const next = await this.options.store.getSubscription(id);
    await this.stopOne(id);
    if (next) {
      await this.startOne(next);
    }
    return next;
  }

  async remove(id: string): Promise<boolean> {
    const current = await this.options.store.getSubscription(id);
    if (!current) {
      return false;
    }
    await this.stopOne(id);
    await this.options.store.deleteSubscription(id);
    await this.options.secrets.delete(current.secretRef);
    return true;
  }

  /** One signed ping, no retry; the attempt is logged like any other. */
  async test(id: string): Promise<WebhookDeliveryRecord | null> {
    const subscription = await this.options.store.getSubscription(id);
    if (!subscription) {
      return null;
    }
    const secret = await this.options.secrets.get(subscription.secretRef);
    const event: BusEvent = {
      seq: 0,
      id: newId(),
      type: WEBHOOK_TEST_EVENT_TYPE,
      source: WEBHOOK_SOURCE,
      subject: id,
      time: this.iso(),
      data: { subscription_id: id },
    };
    const result =
      secret === null
        ? { ok: false, statusCode: null, durationMs: 0, error: "the signing secret is missing" }
        : await deliverOnce({ subscription, secret, event, now: this.now, fetch: this.send });
    const record = this.deliveryRecord(subscription.id, event, 1, result, result.ok ? WebhookDeliveryStatus.Delivered : WebhookDeliveryStatus.Failed, null);
    await this.options.store.addDelivery(record);
    return record;
  }

  deliveries(id: string, page: { before?: string; limit: number }): Promise<WebhookDeliveryRecord[]> {
    return this.options.store.listDeliveries(id, page);
  }

  /** Starts a durable consumer `webhook:<id>` for every enabled subscription. */
  async start(): Promise<void> {
    for (const subscription of await this.options.store.listSubscriptions()) {
      await this.startOne(subscription);
    }
  }

  async stop(): Promise<void> {
    await Promise.all([...this.consumers.keys()].map((id) => this.stopOne(id)));
  }

  private async stopOne(id: string): Promise<void> {
    const handle = this.consumers.get(id);
    this.consumers.delete(id);
    await handle?.stop();
  }

  private async startOne(subscription: WebhookSubscriptionRecord): Promise<void> {
    if (!subscription.enabled || this.consumers.has(subscription.id)) {
      return;
    }
    const attempts = new Map<string, number>();
    const delays = retrySchedule(this.random);
    const handle = await this.options.consumer(
      `webhook:${subscription.id}`,
      subscription.eventTypes,
      (event) => this.handle(subscription.id, event, attempts, delays),
      {
        ...this.options.consumerOptions,
        retryDelaysMs: delays,
        maxAttempts: WEBHOOK_MAX_ATTEMPTS,
        onGap: (range) => {
          this.options.consumerOptions?.onGap?.(range);
          this.gapWork = this.recordGap(subscription.id, range).catch(() => {}); // the hook is synchronous: a failed log write must not stop the consumer
        },
      },
    );
    this.consumers.set(subscription.id, handle);
  }

  /** Resolves when the last gap record has been written (tests wait on it). */
  async gapRecorded(): Promise<void> {
    await this.gapWork;
  }

  /** Events were lost to retention: the delivery log of the subscription says which range. */
  private async recordGap(subscriptionId: string, range: GapRange): Promise<void> {
    await this.options.store.addDelivery({
      id: newId(),
      subscriptionId,
      eventSeq: range.from,
      eventId: `gap:${range.from}..${range.to}`,
      attempt: 1,
      status: WebhookDeliveryStatus.Dead,
      statusCode: null,
      durationMs: 0,
      error: `events lost: ${range.from}..${range.to}`,
      nextAttemptAt: null,
      createdAt: this.iso(),
    });
  }

  private deliveryRecord(
    subscriptionId: string,
    event: BusEvent,
    attempt: number,
    result: { statusCode: number | null; durationMs: number; error: string | null },
    status: WebhookDeliveryRecord["status"],
    nextAttemptAt: string | null,
  ): WebhookDeliveryRecord {
    return {
      id: newId(),
      subscriptionId,
      eventSeq: event.seq,
      eventId: event.id,
      attempt,
      status,
      statusCode: result.statusCode,
      durationMs: result.durationMs,
      error: result.error,
      nextAttemptAt,
      createdAt: this.iso(),
    };
  }

  private async publishFailed(subscription: WebhookSubscriptionRecord, seq: number, attempts: number): Promise<void> {
    await this.options.bus.publish({
      type: EventType.WebhookDeliveryFailed,
      source: WEBHOOK_SOURCE,
      subject: subscription.id,
      data: { subscription_id: subscription.id, tenant: subscription.tenant, seq, attempts },
    });
  }

  /** The consumer handler: one attempt per call; throwing makes the bus retry, then park the event as a dead letter. */
  private async handle(id: string, event: BusEvent, attempts: Map<string, number>, delays: number[]): Promise<void> {
    if (event.source.startsWith(WEBHOOK_SOURCE_PREFIX)) {
      return;
    }
    if (event.type === EventType.WebhookDeliveryFailed && event.subject === id) {
      return;
    }
    const { store } = this.options;
    const subscription = await store.getSubscription(id);
    if (!subscription?.enabled) {
      return;
    }
    const recent = await store.listDeliveries(id, { limit: DELIVERY_LOG_KEEP });
    if (recent.some((row) => row.eventId === event.id && row.status === WebhookDeliveryStatus.Delivered)) {
      return;
    }
    const attempt = (attempts.get(event.id) ?? 0) + 1;
    attempts.set(event.id, attempt);
    const secret = await this.options.secrets.get(subscription.secretRef);
    const result =
      secret === null
        ? { ok: false, statusCode: null, durationMs: 0, error: "the signing secret is missing" }
        : await deliverOnce({ subscription, secret, event, now: this.now, fetch: this.send });

    if (result.ok) {
      attempts.delete(event.id);
      await store.addDelivery(this.deliveryRecord(id, event, attempt, result, WebhookDeliveryStatus.Delivered, null));
      if (subscription.firstFailureAt !== null) {
        await store.updateSubscription(id, { firstFailureAt: null });
      }
      await store.trimDeliveries(id, DELIVERY_LOG_KEEP);
      return;
    }

    const last = attempt >= WEBHOOK_MAX_ATTEMPTS;
    const nextAttemptAt = last ? null : new Date(this.now() + (delays[attempt - 1] ?? 0)).toISOString();
    await store.addDelivery(
      this.deliveryRecord(id, event, attempt, result, last ? WebhookDeliveryStatus.Dead : WebhookDeliveryStatus.Failed, nextAttemptAt),
    );
    await store.trimDeliveries(id, DELIVERY_LOG_KEEP);

    if (subscription.firstFailureAt === null) {
      await store.updateSubscription(id, { firstFailureAt: this.iso() });
    } else if (this.now() - Date.parse(subscription.firstFailureAt) > AUTO_DISABLE_AFTER_MS) {
      await store.updateSubscription(id, { enabled: false, disabledReason: DISABLED_AFTER_FAILURES });
      attempts.delete(event.id);
      await this.publishFailed(subscription, event.seq, attempt);
      // not awaited: stop() waits for the running handler, which is this one
      const handle = this.consumers.get(id);
      this.consumers.delete(id);
      void handle?.stop();
      return;
    }
    if (last) {
      attempts.delete(event.id);
      await this.publishFailed(subscription, event.seq, attempt);
    }
    throw new Error(result.error ?? "delivery failed");
  }
}
