/**
 * Outbound webhooks for a client (`webhooks.*`, docs/WEBHOOKS.md): the `WebhookService` of `@agent-harness/webhooks` over the host's bus, its
 * webhook store and its encrypted secret store, with the records spelled as the wire spells them. The signing secret is stored as a tenant
 * secret (`secret:db:webhook-<id>`): only that reference is ever in a record or on the wire, and `create` answers the value once.
 */

import { AiCallerKind, AiCallerSchema, AiErrorCode } from "@agent-harness/core";
import { deleteSecret, setSecret } from "@agent-harness/plugin-secrets/Db";
import type { MasterKeyFn } from "@agent-harness/plugin-secrets/Db";
import { SecretScope } from "@agent-harness/sessions";
import { OWNER_ONLY, createVisibility } from "@agent-harness/sessions/services";
import type { IAccessPolicy } from "@agent-harness/sessions/services";
import { SessionNotFound, SessionRefused } from "@agent-harness/sessions/services";
import { type InboundHookRecord, type IWebhookStore, type WebhookDeliveryRecord, type WebhookSubscriptionRecord } from "@agent-harness/storage";
import { InboundHookExistsError, InboundHookNameError, type InboundHeaders, type InboundWebhooks, type SecretPort, UrlGuardError, type WebhookService } from "@agent-harness/webhooks";
import type { OpsHost } from "./Context";

export type WebhookSubscriptionWire = {
  readonly id: string;
  readonly url: string;
  readonly event_types: string[];
  readonly secret_ref: string;
  readonly enabled: boolean;
  readonly disabled_reason: string | null;
  readonly created_at: string;
};

/** The attempt's outcome on the wire; each field is null when the attempt did not get that far. */
export type WebhookDeliveryOutcomeWire = {
  readonly status_code: number | null;
  readonly duration_ms: number | null;
  readonly error: string | null;
  readonly next_attempt_at: string | null;
};

export type WebhookDeliveryWire = WebhookDeliveryOutcomeWire & {
  readonly id: string;
  readonly subscription_id: string;
  readonly event_seq: number;
  readonly event_id: string;
  readonly attempt: number;
  readonly status: WebhookDeliveryRecord["status"];
  readonly created_at: string;
};

export type CreateWebhookInput = { readonly url: string; readonly eventTypes: readonly string[]; readonly enabled?: boolean };
export type CreateWebhookOutput = { readonly subscription: WebhookSubscriptionWire; readonly secret: string };
export type UpdateWebhookInput = { readonly id: string; readonly url?: string; readonly eventTypes?: readonly string[]; readonly enabled?: boolean };
export type WebhookDeliveriesInput = { readonly id: string; readonly after?: string; readonly limit?: number };
export type WebhookDeliveriesOutput = { readonly deliveries: WebhookDeliveryWire[]; readonly next?: string };

const DEFAULT_PAGE = 50;

/** Each webhook port call owns its host transaction, before a service starts a consumer or publishes an event. */
export function hostWebhookStore(host: Pick<OpsHost, "withEnv">): IWebhookStore {
  const run = <T>(work: (store: IWebhookStore) => Promise<T>): Promise<T> =>
    host.withEnv(env => work((env.uow as unknown as { webhooks: IWebhookStore }).webhooks));
  return {
    createSubscription: record => run(store => store.createSubscription(record)),
    getSubscription: id => run(store => store.getSubscription(id)),
    listSubscriptions: tenant => run(store => store.listSubscriptions(tenant)),
    updateSubscription: (id, patch) => run(store => store.updateSubscription(id, patch)),
    deleteSubscription: id => run(store => store.deleteSubscription(id)),
    addDelivery: record => run(store => store.addDelivery(record)),
    updateDelivery: (id, patch) => run(store => store.updateDelivery(id, patch)),
    listDeliveries: (id, page) => run(store => store.listDeliveries(id, page)),
    trimDeliveries: (id, keep) => run(store => store.trimDeliveries(id, keep)),
    createInboundHook: record => run(store => store.createInboundHook(record)),
    getInboundHook: name => run(store => store.getInboundHook(name)),
    listInboundHooks: () => run(store => store.listInboundHooks()),
    updateInboundHook: (name, patch) => run(store => store.updateInboundHook(name, patch)),
    deleteInboundHook: name => run(store => store.deleteInboundHook(name)),
    markSeen: (hook, id, expiresAt, now) => run(store => store.markSeen(hook, id, expiresAt, now)),
    purgeSeen: now => run(store => store.purgeSeen(now)),
  };
}

export function subscriptionWire(record: WebhookSubscriptionRecord): WebhookSubscriptionWire {
  return {
    id: record.id,
    url: record.url,
    event_types: record.eventTypes,
    secret_ref: record.secretRef,
    enabled: record.enabled,
    disabled_reason: record.disabledReason,
    created_at: record.createdAt,
  };
}

export function deliveryWire(record: WebhookDeliveryRecord): WebhookDeliveryWire {
  return {
    id: record.id,
    subscription_id: record.subscriptionId,
    event_seq: record.eventSeq,
    event_id: record.eventId,
    attempt: record.attempt,
    status: record.status,
    status_code: record.statusCode,
    duration_ms: record.durationMs,
    error: record.error,
    next_attempt_at: record.nextAttemptAt,
    created_at: record.createdAt,
  };
}

/** The host acts for the secret: the scope `webhooks:write` already authorised the call, so the tenant-administrator check of the secret store is met by the host itself. */
const HOST_ADMIN: IAccessPolicy = Object.assign(Object.create(OWNER_ONLY) as IAccessPolicy, { visibility: () => createVisibility({ everything: true }) });

/** The signing secrets in the host's encrypted store (the `db` scheme), in the host's tenant. */
export function webhookSecretPort(host: OpsHost, masterKey: MasterKeyFn): SecretPort {
  const actor = AiCallerSchema.parse({ id: "host", kind: AiCallerKind.Service });
  return {
    async set(name, value) {
      await host.withEnv((env) => setSecret(env, { masterKey }, { actor, scope: SecretScope.Tenant, name, value, tenant: host.tenant }), { access: HOST_ADMIN });
      return `secret:db:${name}`;
    },
    async get(ref) {
      return await host.withEnv(async env => {
        const store = env.secrets;
        if (store === undefined || store === null) {
          throw new SessionRefused(AiErrorCode.SecretStoreUnavailable, "webhooks need the secrets seam (set the `secrets` option and a master key)");
        }
        return await store.tryResolve(ref, { tenant: host.tenant });
      });
    },
    async delete(ref) {
      const name = ref.replace(/^secret:db:/, "");
      await host.withEnv((env) => deleteSecret(env, { actor, scope: SecretScope.Tenant, name, tenant: host.tenant }), { access: HOST_ADMIN }).catch(() => undefined);
    },
  };
}

const notFound = (id: string): SessionNotFound => new SessionNotFound(AiErrorCode.WebhookNotFound, `no webhook '${id}'`);

/** The guard's refusals are `webhook_url_invalid`; everything else passes through. */
async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof UrlGuardError) {
      throw new SessionRefused(AiErrorCode.WebhookUrlInvalid, error.message);
    }
    throw error;
  }
}

export async function createWebhookOf(service: WebhookService, input: CreateWebhookInput): Promise<CreateWebhookOutput> {
  const made = await guarded(() => service.create({ url: input.url, eventTypes: [...input.eventTypes], ...(input.enabled === undefined ? {} : { enabled: input.enabled }) }));
  return { subscription: subscriptionWire(made.subscription), secret: made.secret };
}

export async function listWebhooksOf(service: WebhookService): Promise<{ subscriptions: WebhookSubscriptionWire[] }> {
  return { subscriptions: (await service.list()).map(subscriptionWire) };
}

export async function updateWebhookOf(service: WebhookService, input: UpdateWebhookInput): Promise<{ subscription: WebhookSubscriptionWire }> {
  const next = await guarded(() =>
    service.update(input.id, {
      ...(input.url === undefined ? {} : { url: input.url }),
      ...(input.eventTypes === undefined ? {} : { eventTypes: [...input.eventTypes] }),
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    }),
  );
  if (next === null) {
    throw notFound(input.id);
  }
  return { subscription: subscriptionWire(next) };
}

export async function deleteWebhookOf(service: WebhookService, id: string): Promise<Record<string, never>> {
  if (!(await service.remove(id))) {
    throw notFound(id);
  }
  return {};
}

export async function testWebhookOf(service: WebhookService, id: string): Promise<{ delivery: WebhookDeliveryWire }> {
  const record = await service.test(id);
  if (record === null) {
    throw notFound(id);
  }
  return { delivery: deliveryWire(record) };
}

/** Newest first; `after` is the `next` of the previous page (the `created_at` of its last row). */
export async function webhookDeliveriesOf(service: WebhookService, store: IWebhookStore, input: WebhookDeliveriesInput): Promise<WebhookDeliveriesOutput> {
  if ((await store.getSubscription(input.id)) === null) {
    throw notFound(input.id);
  }
  const limit = input.limit ?? DEFAULT_PAGE;
  const rows = await service.deliveries(input.id, { limit: limit + 1, ...(input.after === undefined || input.after === "" ? {} : { before: input.after }) });
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { deliveries: page.map(deliveryWire), ...(rows.length > limit && last !== undefined ? { next: last.createdAt } : {}) };
}

export type InboundHookWire = {
  readonly name: string;
  readonly event_type: string;
  readonly secret_ref: string;
  readonly enabled: boolean;
  readonly created_at: string;
};
export type CreateInboundHookInput = { readonly name: string; readonly enabled?: boolean };
export type CreateInboundHookOutput = { readonly hook: InboundHookWire; readonly secret: string };
export type ReceiveWebhookInput = { readonly name: string; readonly headers: InboundHeaders; readonly body: Uint8Array | string };
/** `status` is the HTTP status the route answers (202, 401, 404, 409, 413). */
export type ReceiveWebhookOutput = { readonly status: number; readonly outcome: string };

export function inboundHookWire(record: InboundHookRecord): InboundHookWire {
  return { name: record.name, event_type: record.eventType, secret_ref: record.secretRef, enabled: record.enabled, created_at: record.createdAt };
}

export async function createInboundHookOf(inbound: InboundWebhooks, input: CreateInboundHookInput): Promise<CreateInboundHookOutput> {
  try {
    const made = await inbound.create({ name: input.name, ...(input.enabled === undefined ? {} : { enabled: input.enabled }) });
    return { hook: inboundHookWire(made.hook), secret: made.secret };
  } catch (error) {
    if (error instanceof InboundHookNameError) {
      throw new SessionRefused(AiErrorCode.InboundHookInvalid, error.message);
    }
    if (error instanceof InboundHookExistsError) {
      throw new SessionRefused(AiErrorCode.InboundHookExists, error.message);
    }
    throw error;
  }
}

export async function listInboundHooksOf(inbound: InboundWebhooks): Promise<{ hooks: InboundHookWire[] }> {
  return { hooks: (await inbound.list()).map(inboundHookWire) };
}

export async function deleteInboundHookOf(inbound: InboundWebhooks, name: string): Promise<Record<string, never>> {
  if (!(await inbound.remove(name))) {
    throw new SessionNotFound(AiErrorCode.InboundHookNotFound, `no inbound hook '${name}'`);
  }
  return {};
}

export async function receiveWebhookOf(inbound: InboundWebhooks, input: ReceiveWebhookInput): Promise<ReceiveWebhookOutput> {
  const { status, outcome } = await inbound.receive(input.name, input.headers, input.body);
  return { status, outcome };
}
