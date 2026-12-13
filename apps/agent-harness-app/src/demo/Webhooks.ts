import { WebhookDeliveryStatus } from "@agent-harness/client-sdk";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";
import type { MethodResult } from "@agent-harness/client-sdk";

import type { DemoContext } from "./Context";

// The webhooks of the demo world (docs/EVENT_BUS.md): in memory. A subscription is checked for an https or http url; nothing is ever sent. A `webhooks.test` makes
// one delivered row, so the history of the page has something to show.

type Subscription = MethodResult<"webhooks.list">["subscriptions"][number];
type Delivery = MethodResult<"webhooks.test">["delivery"];
type InboundHook = MethodResult<"webhooks.inbound_list">["hooks"][number];

export function createWebhooks(context: DemoContext): Script {
  const subscriptions: Subscription[] = [];
  const deliveries: Delivery[] = [];
  const hooks: InboundHook[] = [];
  const find = (id: string): Subscription => {
    const found = subscriptions.find((one) => one.id === id);
    if (found === undefined) {
      throw fail("webhook_not_found", `There is no webhook ${id}`);
    }
    return found;
  };
  const checkUrl = (url: string): void => {
    if (!/^https?:\/\/[^\s/]+/i.test(url)) {
      throw fail("webhook_url_invalid", "The url must start with https:// (or http://) and name a host");
    }
  };
  const replace = (next: Subscription): Subscription => {
    subscriptions.splice(subscriptions.findIndex((one) => one.id === next.id), 1, next);
    return next;
  };

  return {
    "webhooks.create": (params) => {
      const p = params as { url: string; eventTypes: string[]; enabled?: boolean };
      checkUrl(p.url);
      const id = context.nextId("whk");
      const subscription: Subscription = { id, url: p.url, eventTypes: p.eventTypes, secretRef: `secret:db:webhook_${id}`, enabled: p.enabled ?? true, disabledReason: null, createdAt: context.now() };
      subscriptions.push(subscription);
      return { subscription, secret: `whsec_${id}` };
    },
    "webhooks.list": () => ({ subscriptions: [...subscriptions] }),
    "webhooks.update": (params) => {
      const p = params as { id: string; url?: string; eventTypes?: string[]; enabled?: boolean };
      const current = find(p.id);
      if (p.url !== undefined) {
        checkUrl(p.url);
      }
      const enabled = p.enabled ?? current.enabled;
      return {
        subscription: replace({ ...current, url: p.url ?? current.url, eventTypes: p.eventTypes ?? current.eventTypes, enabled, disabledReason: enabled ? null : current.disabledReason }),
      };
    },
    "webhooks.delete": (params) => {
      const id = (params as { id: string }).id;
      subscriptions.splice(subscriptions.indexOf(find(id)), 1);
      return {};
    },
    "webhooks.test": (params) => {
      const subscription = find((params as { id: string }).id);
      const at = context.now();
      const delivery: Delivery = {
        id: context.nextId("dlv"),
        subscriptionId: subscription.id,
        eventSeq: 0,
        eventId: context.nextId("evt"),
        attempt: 1,
        status: WebhookDeliveryStatus.Delivered,
        statusCode: 200,
        durationMs: 42,
        error: null,
        nextAttemptAt: null,
        createdAt: at,
      };
      deliveries.unshift(delivery);
      return { delivery };
    },
    "webhooks.deliveries": (params) => {
      const p = params as { id: string; limit?: number };
      find(p.id);
      return { deliveries: deliveries.filter((one) => one.subscriptionId === p.id).slice(0, p.limit ?? 50) };
    },
    "webhooks.inbound_create": (params) => {
      const p = params as { name: string; enabled?: boolean };
      if (!/^[a-z0-9_-]{1,64}$/.test(p.name)) {
        throw fail("inbound_hook_invalid", "A hook name is lower case letters, digits, _ and -, 1 to 64 characters");
      }
      if (hooks.some((one) => one.name === p.name)) {
        throw fail("inbound_hook_exists", `The inbound hook ${p.name} exists already`);
      }
      const hook: InboundHook = { name: p.name, eventType: `external.${p.name}.received`, secretRef: `secret:db:webhook-in-${p.name}`, enabled: p.enabled ?? true, createdAt: context.now() };
      hooks.push(hook);
      return { hook, secret: `whsec_${p.name}` };
    },
    "webhooks.inbound_list": () => ({ hooks: [...hooks] }),
    "webhooks.inbound_delete": (params) => {
      const index = hooks.findIndex((one) => one.name === (params as { name: string }).name);
      if (index < 0) {
        throw fail("inbound_hook_not_found", "There is no such inbound hook");
      }
      hooks.splice(index, 1);
      return {};
    },
  };
}
