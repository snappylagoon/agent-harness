/**
 * Plugin reactions on the host (docs/PLUGIN_DATA.md, "Reactions"): bind a change of a plugin collection to an action, and read, change, delete
 * and retry the bindings. These are HOST methods only: the public protocol rows (scope `plugin_data:admin`) wait for step p2b.
 *
 * Creating a binding is the approval of what a woken agent may do: the answer of `createPluginReaction` for an `agent_wake` shows the exact tools
 * and the access level the binding fixed (`approval`), and the turns it starts never ask for a permission. The tools and the access of a binding
 * cannot be edited: a different set is a new binding, answered and approved again. The records go out in the wire's spelling (snake_case).
 */

import { AiErrorCode, PluginReactionActionKind, newId, parseReactionBinding } from "@agent-harness/core";
import type { PluginReactionAction, PluginReactionDeliveryState, PluginReactionFilter } from "@agent-harness/core";
import type { ReactionDispatcher } from "@agent-harness/plugin-data";
import { SessionNotFound, SessionRefused } from "@agent-harness/sessions/services";
import {
  newPluginReaction,
  type PluginReactionDeliveryRecord,
  type PluginReactionRecord,
  type IPluginDataRepository,
  type IPluginReactionRepository,
} from "@agent-harness/sessions";
import { UrlGuardError, assertPublicUrl, generateSecret } from "@agent-harness/webhooks";
import type { SecretPort, UrlGuardOptions } from "@agent-harness/webhooks";
import type { OpsHost } from "./Context";

export type PluginReactionWire = {
  readonly id: string;
  readonly plugin: string;
  readonly collection: string;
  readonly scope_kind: string | null;
  readonly scope_id: string | null;
  readonly ops: string[];
  readonly filter: PluginReactionFilter | null;
  readonly action: PluginReactionAction;
  readonly enabled: boolean;
  readonly max_attempts: number;
  readonly backoff_seconds: number[];
  readonly created_by: string;
  readonly created_at: string | null;
  readonly cursor_seq: number;
};

/** The retry bookkeeping of a delivery on the wire: the time of the next attempt (ISO) and the last error. */
export type PluginReactionRetryWire = {
  readonly next_attempt_at: string | null;
  readonly last_error: string | null;
};

export type PluginReactionDeliveryWire = PluginReactionRetryWire & {
  readonly reaction_id: string;
  readonly event_id: string;
  readonly event_seq: number;
  readonly state: PluginReactionDeliveryState;
  readonly attempts: number;
  readonly created_at: string | null;
} & {
  readonly updated_at: string | null;
};

/** What a client sends: a binding as `parseReactionBinding` takes it; a webhook action has a `url` and no `secret_ref` (the host makes the secret). */
export type CreatePluginReactionInput = Readonly<Record<string, unknown>>;
export type CreatePluginReactionOutput = {
  readonly reaction: PluginReactionWire;
  /** A webhook's signing secret, answered once. */
  readonly secret?: string;
  /** An agent wake: exactly what the turns it starts may use. This answer is the approval, shown to the user once. */
  readonly approval?: { readonly session_id: string; readonly tools: string[]; readonly access: string; readonly asks_permission: false };
};
export type UpdatePluginReactionInput = {
  readonly id: string;
  readonly enabled?: boolean;
  readonly ops?: readonly string[];
  readonly filter?: PluginReactionFilter | null;
  /** The text of an `agent_wake` message (the tools and the access are not editable). */
  readonly template?: string;
};
export type PluginReactionDeliveriesInput = { readonly id: string; readonly state?: PluginReactionDeliveryState };

export type PluginReactionMethodsDeps = {
  readonly tenant: string;
  /** Each call of the port owns its host transaction. */
  readonly reactions: IPluginReactionRepository;
  readonly data: Pick<IPluginDataRepository, "getCollection">;
  readonly secrets: SecretPort;
  readonly urlGuard: UrlGuardOptions;
  readonly dispatcher: Pick<ReactionDispatcher, "retry" | "pass">;
  readonly caller: string;
  readonly newId?: () => string;
};

const notFound = (id: string): SessionNotFound => new SessionNotFound(AiErrorCode.ReactionNotFound, `no reaction '${id}'`);
const invalid = (message: string): SessionRefused => new SessionRefused(AiErrorCode.ReactionInvalid, message);
const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

export function reactionWire(record: PluginReactionRecord): PluginReactionWire {
  return {
    id: record.id,
    plugin: record.plugin,
    collection: record.collection,
    scope_kind: record.scopeKind,
    scope_id: record.scopeId,
    ops: [...record.ops],
    filter: record.filter,
    action: record.action,
    enabled: record.enabled,
    max_attempts: record.maxAttempts,
    backoff_seconds: [...record.backoffSeconds],
    created_by: record.createdBy,
    created_at: iso(record.createdAt),
    cursor_seq: record.cursorSeq,
  };
}

export function reactionDeliveryWire(record: PluginReactionDeliveryRecord): PluginReactionDeliveryWire {
  return {
    reaction_id: record.reactionId,
    event_id: record.eventId,
    event_seq: record.eventSeq,
    state: record.state,
    attempts: record.attempts,
    next_attempt_at: iso(record.nextAttemptAt),
    last_error: record.lastError,
    created_at: iso(record.createdAt),
    updated_at: iso(record.updatedAt),
  };
}

const secretName = (id: string): string => `plugin-reaction-${id}`;

export async function createPluginReactionOf(deps: PluginReactionMethodsDeps, input: CreatePluginReactionInput): Promise<CreatePluginReactionOutput> {
  const action = input.action as { kind?: string; secret_ref?: string } | undefined;
  const isWebhook = action?.kind === PluginReactionActionKind.Webhook;
  // a webhook's secret does not exist yet: it is made after the checks
  const parsed = parseReactionBinding(isWebhook ? { ...input, action: { ...action, secret_ref: "pending" } } : input);
  if (!parsed.ok) {
    throw new SessionRefused(AiErrorCode.ReactionInvalid, parsed.errors.map((error) => `${error.path}: ${error.message}`).join("; "), { errors: parsed.errors });
  }
  const binding = parsed.value;
  if ((await deps.data.getCollection(deps.tenant, binding.plugin, binding.collection)) === null) {
    throw invalid(`no collection '${binding.collection}' of plugin '${binding.plugin}'`);
  }
  const id = `rx_${(deps.newId ?? newId)()}`;
  let secret: string | undefined;
  let bound: PluginReactionAction = binding.action;
  if (bound.kind === PluginReactionActionKind.Webhook) {
    try {
      await assertPublicUrl(bound.url, deps.urlGuard);
    } catch (error) {
      if (error instanceof UrlGuardError) throw new SessionRefused(AiErrorCode.WebhookUrlInvalid, error.message);
      throw error;
    }
    secret = generateSecret();
    bound = { kind: bound.kind, url: bound.url, secret_ref: await deps.secrets.set(secretName(id), secret) };
  }
  const record = await deps.reactions.putReaction(
    newPluginReaction({
      id,
      tenant: deps.tenant,
      plugin: binding.plugin,
      collection: binding.collection,
      scopeKind: binding.scope_kind,
      scopeId: binding.scope_id,
      ops: [...binding.ops],
      filter: binding.filter,
      action: bound,
      enabled: binding.enabled,
      maxAttempts: binding.max_attempts,
      backoffSeconds: [...binding.backoff_seconds],
      createdBy: deps.caller,
    }),
  );
  void deps.dispatcher.pass();
  return {
    reaction: reactionWire(record),
    ...(secret === undefined ? {} : { secret }),
    ...(bound.kind === PluginReactionActionKind.AgentWake ? { approval: { session_id: bound.session_id, tools: [...bound.tools], access: bound.access, asks_permission: false as const } } : {}),
  };
}

export async function listPluginReactionsOf(deps: PluginReactionMethodsDeps, input: { readonly plugin?: string; readonly collection?: string; readonly enabled?: boolean } = {}): Promise<{ reactions: PluginReactionWire[] }> {
  return { reactions: (await deps.reactions.listReactions(deps.tenant, input)).map(reactionWire) };
}

export async function getPluginReactionOf(deps: PluginReactionMethodsDeps, id: string): Promise<{ reaction: PluginReactionWire }> {
  const record = await deps.reactions.getReaction(deps.tenant, id);
  if (record === null) throw notFound(id);
  return { reaction: reactionWire(record) };
}

export async function updatePluginReactionOf(deps: PluginReactionMethodsDeps, input: UpdatePluginReactionInput): Promise<{ reaction: PluginReactionWire }> {
  const record = await deps.reactions.getReaction(deps.tenant, input.id);
  if (record === null) throw notFound(input.id);
  if (input.template !== undefined && record.action.kind !== PluginReactionActionKind.AgentWake) throw invalid("only an agent_wake reaction has a template");
  const action = input.template === undefined ? record.action : { ...record.action, template: input.template };
  // the merged binding must still be valid
  const parsed = parseReactionBinding({
    plugin: record.plugin,
    collection: record.collection,
    scope_kind: record.scopeKind,
    scope_id: record.scopeId,
    ops: input.ops ?? record.ops,
    filter: input.filter === undefined ? record.filter : input.filter,
    action,
    enabled: input.enabled ?? record.enabled,
    max_attempts: record.maxAttempts,
    backoff_seconds: record.backoffSeconds,
  });
  if (!parsed.ok) throw new SessionRefused(AiErrorCode.ReactionInvalid, parsed.errors.map((error) => `${error.path}: ${error.message}`).join("; "), { errors: parsed.errors });
  const next = await deps.reactions.putReaction({ ...record, ops: [...parsed.value.ops], filter: parsed.value.filter, action: action as PluginReactionAction, enabled: parsed.value.enabled });
  void deps.dispatcher.pass();
  return { reaction: reactionWire(next) };
}

export async function deletePluginReactionOf(deps: PluginReactionMethodsDeps, id: string): Promise<Record<string, never>> {
  const record = await deps.reactions.getReaction(deps.tenant, id);
  if (record === null || !(await deps.reactions.deleteReaction(deps.tenant, id))) throw notFound(id);
  if (record.action.kind === PluginReactionActionKind.Webhook) await deps.secrets.delete(record.action.secret_ref);
  return {};
}

export async function retryPluginReactionDeliveryOf(deps: PluginReactionMethodsDeps, input: { readonly id: string; readonly eventId: string }): Promise<{ retried: boolean }> {
  if ((await deps.reactions.getReaction(deps.tenant, input.id)) === null) throw notFound(input.id);
  const retried = await deps.dispatcher.retry(input.id, input.eventId);
  if (retried) void deps.dispatcher.pass();
  return { retried };
}

export async function listPluginReactionDeliveriesOf(deps: PluginReactionMethodsDeps, input: PluginReactionDeliveriesInput): Promise<{ deliveries: PluginReactionDeliveryWire[] }> {
  if ((await deps.reactions.getReaction(deps.tenant, input.id)) === null) throw notFound(input.id);
  return { deliveries: (await deps.reactions.listDeliveries(input.id, input.state)).map(reactionDeliveryWire) };
}

/** Each port call owns its host transaction (as `hostWebhookStore`). */
export function hostReactionPorts(host: Pick<OpsHost, "withEnv">): { reactions: IPluginReactionRepository; data: Pick<IPluginDataRepository, "getCollection" | "events" | "eventHead"> } {
  const reactionsOf = <T>(work: (store: IPluginReactionRepository) => Promise<T>): Promise<T> => host.withEnv((env) => work(env.uow.pluginReactions));
  const dataOf = <T>(work: (store: IPluginDataRepository) => Promise<T>): Promise<T> => host.withEnv((env) => work(env.uow.pluginData));
  const reactions: IPluginReactionRepository = {
    putReaction: (record) => reactionsOf((s) => s.putReaction(record)),
    getReaction: (tenant, id) => reactionsOf((s) => s.getReaction(tenant, id)),
    listReactions: (tenant, filter) => reactionsOf((s) => s.listReactions(tenant, filter)),
    deleteReaction: (tenant, id) => reactionsOf((s) => s.deleteReaction(tenant, id)),
    advanceCursor: (tenant, id, seq) => reactionsOf((s) => s.advanceCursor(tenant, id, seq)),
    enqueueDelivery: (record) => reactionsOf((s) => s.enqueueDelivery(record)),
    dueDeliveries: (now, limit) => reactionsOf((s) => s.dueDeliveries(now, limit)),
    saveDelivery: (record) => reactionsOf((s) => s.saveDelivery(record)),
    listDeliveries: (id, state) => reactionsOf((s) => s.listDeliveries(id, state)),
  };
  const data: Pick<IPluginDataRepository, "getCollection" | "events" | "eventHead"> = {
    getCollection: (tenant, plugin, name) => dataOf((s) => s.getCollection(tenant, plugin, name)),
    events: (key, afterSeq, limit) => dataOf((s) => s.events(key, afterSeq, limit)),
    eventHead: (key) => dataOf((s) => s.eventHead(key)),
  };
  return { reactions, data };
}
