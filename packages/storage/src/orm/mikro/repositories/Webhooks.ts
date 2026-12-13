import { newId } from "@agent-harness/core";
/** `MikroWebhookStore`: `IWebhookStore` over MikroORM, on one `MikroUnit`. */

import type {
  InboundHookPatch,
  InboundHookRecord,
  IWebhookStore,
  WebhookDeliveryPage,
  WebhookDeliveryPatch,
  WebhookDeliveryRecord,
  WebhookSubscriptionPatch,
  WebhookSubscriptionRecord,
} from "../../../Webhooks";
import { WebhookDeliveryEntity, WebhookInboundHookEntity, WebhookSeenIdEntity, WebhookSubscriptionEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

export class MikroWebhookStore implements IWebhookStore {
  constructor(private readonly unit: MikroUnit) {}

  async createSubscription(record: WebhookSubscriptionRecord): Promise<void> {
    await this.unit.insert(WebhookSubscriptionEntity, record);
  }

  async getSubscription(id: string): Promise<WebhookSubscriptionRecord | null> {
    return await this.unit.one<WebhookSubscriptionRecord>(WebhookSubscriptionEntity, { id });
  }

  async listSubscriptions(tenant?: string): Promise<WebhookSubscriptionRecord[]> {
    return await this.unit.rows<WebhookSubscriptionRecord>(WebhookSubscriptionEntity, tenant === undefined ? {} : { tenant }, {
      orderBy: { createdAt: "asc", id: "asc" },
    });
  }

  async updateSubscription(id: string, patch: WebhookSubscriptionPatch): Promise<boolean> {
    if (Object.keys(patch).length === 0) {
      return (await this.getSubscription(id)) !== null;
    }
    return (await this.unit.update(WebhookSubscriptionEntity, { id }, patch)) > 0;
  }

  async deleteSubscription(id: string): Promise<boolean> {
    await this.unit.delete(WebhookDeliveryEntity, { subscriptionId: id });
    return (await this.unit.delete(WebhookSubscriptionEntity, { id })) > 0;
  }

  async addDelivery(record: WebhookDeliveryRecord): Promise<void> {
    await this.unit.insert(WebhookDeliveryEntity, record);
  }

  async updateDelivery(id: string, patch: WebhookDeliveryPatch): Promise<boolean> {
    if (Object.keys(patch).length === 0) {
      return (await this.unit.count(WebhookDeliveryEntity, { id })) > 0;
    }
    return (await this.unit.update(WebhookDeliveryEntity, { id }, patch)) > 0;
  }

  async listDeliveries(subscriptionId: string, page: WebhookDeliveryPage): Promise<WebhookDeliveryRecord[]> {
    const where = page.before === undefined ? { subscriptionId } : { subscriptionId, createdAt: { $lt: page.before } };
    return await this.unit.rows<WebhookDeliveryRecord>(WebhookDeliveryEntity, where, { orderBy: { createdAt: "desc", id: "desc" }, limit: page.limit });
  }

  async trimDeliveries(subscriptionId: string, keep: number): Promise<number> {
    const kept = Math.max(0, keep);
    const total = await this.unit.count(WebhookDeliveryEntity, { subscriptionId });
    if (total <= kept) {
      return 0;
    }
    const old = await this.unit.rows<{ id: string }>(WebhookDeliveryEntity, { subscriptionId }, {
      orderBy: { createdAt: "desc", id: "desc" },
      offset: kept,
      limit: total - kept,
    });
    return await this.unit.delete(WebhookDeliveryEntity, { id: { $in: old.map((row) => row.id) } });
  }

  async createInboundHook(record: InboundHookRecord): Promise<void> {
    await this.unit.insert(WebhookInboundHookEntity, record);
  }

  async getInboundHook(name: string): Promise<InboundHookRecord | null> {
    return await this.unit.one<InboundHookRecord>(WebhookInboundHookEntity, { name });
  }

  async listInboundHooks(): Promise<InboundHookRecord[]> {
    return await this.unit.rows<InboundHookRecord>(WebhookInboundHookEntity, {}, { orderBy: { createdAt: "asc", name: "asc" } });
  }

  async updateInboundHook(name: string, patch: InboundHookPatch): Promise<boolean> {
    if (Object.keys(patch).length === 0) {
      return (await this.getInboundHook(name)) !== null;
    }
    return (await this.unit.update(WebhookInboundHookEntity, { name }, patch)) > 0;
  }

  async deleteInboundHook(name: string): Promise<boolean> {
    await this.unit.delete(WebhookSeenIdEntity, { hook: name });
    return (await this.unit.delete(WebhookInboundHookEntity, { name })) > 0;
  }

  async markSeen(hook: string, webhookId: string, expiresAt: string, now: string): Promise<boolean> {
    await this.unit.delete(WebhookSeenIdEntity, { hook, webhookId, expiresAt: { $lte: now } });
    const row = { id: newId(), hook, webhookId, seenAt: now, expiresAt };
    // a lost race inserts nothing (no error, so a PostgreSQL transaction stays usable); the row read back says who won
    await this.unit.use(async (em) => {
      await em.createQueryBuilder(WebhookSeenIdEntity).insert(row as never).onConflict(["hook", "webhookId"]).ignore().execute();
    });
    const stored = await this.unit.one<{ id: string }>(WebhookSeenIdEntity, { hook, webhookId });
    return stored?.id === row.id;
  }

  async purgeSeen(now: string): Promise<number> {
    return await this.unit.delete(WebhookSeenIdEntity, { expiresAt: { $lte: now } });
  }
}
