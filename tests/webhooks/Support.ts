import type {
  InboundHookPatch,
  InboundHookRecord,
  IWebhookStore,
  WebhookDeliveryRecord,
  WebhookSubscriptionPatch,
  WebhookSubscriptionRecord,
} from "../../packages/storage/src";
import type { SecretPort } from "../../packages/webhooks/src";

/** An in-memory `IWebhookStore` for the package tests. */
export class MemoryStore implements IWebhookStore {
  subs = new Map<string, WebhookSubscriptionRecord>();
  rows: WebhookDeliveryRecord[] = [];
  hooks = new Map<string, InboundHookRecord>();
  seen = new Map<string, string>();
  async createSubscription(r: WebhookSubscriptionRecord): Promise<void> {
    this.subs.set(r.id, { ...r });
  }
  async getSubscription(id: string): Promise<WebhookSubscriptionRecord | null> {
    const r = this.subs.get(id);
    return r ? { ...r } : null;
  }
  async listSubscriptions(): Promise<WebhookSubscriptionRecord[]> {
    return [...this.subs.values()].map((r) => ({ ...r }));
  }
  async updateSubscription(id: string, patch: WebhookSubscriptionPatch): Promise<boolean> {
    const r = this.subs.get(id);
    if (r) {
      Object.assign(r, patch);
    }
    return !!r;
  }
  async deleteSubscription(id: string): Promise<boolean> {
    this.rows = this.rows.filter((d) => d.subscriptionId !== id);
    return this.subs.delete(id);
  }
  async addDelivery(r: WebhookDeliveryRecord): Promise<void> {
    this.rows.push(r);
  }
  async updateDelivery(): Promise<boolean> {
    return true;
  }
  async listDeliveries(id: string, page: { limit: number }): Promise<WebhookDeliveryRecord[]> {
    return this.rows.filter((d) => d.subscriptionId === id).reverse().slice(0, page.limit);
  }
  async trimDeliveries(): Promise<number> {
    return 0;
  }
  async createInboundHook(r: InboundHookRecord): Promise<void> {
    this.hooks.set(r.name, { ...r });
  }
  async getInboundHook(name: string): Promise<InboundHookRecord | null> {
    const r = this.hooks.get(name);
    return r ? { ...r } : null;
  }
  async listInboundHooks(): Promise<InboundHookRecord[]> {
    return [...this.hooks.values()].map((r) => ({ ...r }));
  }
  async updateInboundHook(name: string, patch: InboundHookPatch): Promise<boolean> {
    const r = this.hooks.get(name);
    if (r) {
      Object.assign(r, patch);
    }
    return !!r;
  }
  async deleteInboundHook(name: string): Promise<boolean> {
    for (const key of [...this.seen.keys()]) {
      if (key.startsWith(`${name}\n`)) {
        this.seen.delete(key);
      }
    }
    return this.hooks.delete(name);
  }
  async markSeen(hook: string, webhookId: string, expiresAt: string, now: string): Promise<boolean> {
    const key = `${hook}\n${webhookId}`;
    const held = this.seen.get(key);
    if (held !== undefined && held > now) {
      return false;
    }
    this.seen.set(key, expiresAt);
    return true;
  }
  async purgeSeen(now: string): Promise<number> {
    let removed = 0;
    for (const [key, expiresAt] of this.seen) {
      if (expiresAt <= now) {
        this.seen.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

export class MemorySecrets implements SecretPort {
  values = new Map<string, string>();
  async set(name: string, value: string): Promise<string> {
    this.values.set(`secret:db:${name}`, value);
    return `secret:db:${name}`;
  }
  async get(ref: string): Promise<string | null> {
    return this.values.get(ref) ?? null;
  }
  async delete(ref: string): Promise<void> {
    this.values.delete(ref);
  }
}
