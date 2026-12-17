/**
 * The actions of a plugin reaction (docs/PLUGIN_DATA.md, "Reaction actions"): what the dispatcher of `@agent-harness/plugin-data` calls for a
 * delivery. Each one gets the reaction, the stored event and the context (`dedupeKey` = `reaction:event`, the same for every repeat), and answers
 * `ok` or a failure the dispatcher retries (backoff, `retryAfterMs`) until the delivery goes dead.
 *
 * - `webhook`: one signed POST of the change event (never a record read again), `webhook-id` and `idempotency-key` = the event id.
 * - `automation`: starts a run with the stored grant (approved by a person earlier); a grant that is not approved or was revoked fails the delivery.
 * - `agent_wake`: a turn in the stored session. The binding was the approval: the turn never asks (autonomous), it is offered exactly the stored tools,
 *   and the access level of the binding is its ceiling. The message carries a reference to the event, never the record.
 */

import { AiCallerKind, AiCallerSchema, PluginReactionActionKind, type PluginReactionAction } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { pluginDataEventType } from "@agent-harness/event-bus";
import type { BusEvent } from "@agent-harness/event-bus";
import { toChangeEvent } from "@agent-harness/plugin-data";
import type { ReactionActionFn, ReactionActions } from "@agent-harness/plugin-data";
import { TRUSTED_WAKE_METADATA } from "@agent-harness/sessions/services";
import type { PluginEventRecord, PluginReactionRecord } from "@agent-harness/sessions";
import { deliverOnce } from "@agent-harness/webhooks";
import type { FetchLike, SecretPort } from "@agent-harness/webhooks";

/** The most wakes one reaction starts in a minute: a burst of events cannot start a burst of turns. */
export const REACTION_WAKES_PER_MINUTE = 10;
export const REACTION_EVENT_SOURCE = "plugin_data";

type Action<K extends PluginReactionAction["kind"]> = Extract<PluginReactionAction, { kind: K }>;

/** What the actions need of the host: kept small so a test can fake it. */
export type PluginReactionActionDeps = {
  readonly secrets: SecretPort;
  /** Pass the `guardedFetch` of the webhooks service: it refuses private addresses and redirects. */
  readonly fetch: FetchLike;
  readonly now: () => number;
  readonly getAutomationGrant: (input: { caller: AiCaller; grantId: string }) => Promise<{ sessionId: string; state: { kind: string } }>;
  readonly startAutomationRun: (input: { caller: AiCaller; sessionId: string; requestId: string; grantId: string; inputs: Readonly<Record<string, unknown>> }) => Promise<unknown>;
  /** The host's own start of a turn: it may carry `TRUSTED_WAKE_METADATA`, which the client door refuses. */
  readonly startWake: (input: { caller: AiCaller; sessionId: string; message: string; idempotencyKey: string; metadata: Readonly<Record<string, string>> }) => Promise<unknown>;
};

/** The reaction acts as a service for the person who bound it: nobody is there to answer. */
export const reactionCaller = (reaction: Pick<PluginReactionRecord, "createdBy">): AiCaller => AiCallerSchema.parse({ id: reaction.createdBy, kind: AiCallerKind.Service });

/** What the binding fixed for a woken turn: the exact tools and the access ceiling. This is what the user approves once, at binding. */
export function wakeGrantOf(action: Action<typeof PluginReactionActionKind.AgentWake>): { readonly tools: readonly string[]; readonly access: Action<typeof PluginReactionActionKind.AgentWake>["access"] } {
  return { tools: [...action.tools], access: action.access };
}

/**
 * The permission settings a woken turn runs with: autonomous (nothing is asked), `allow` the exact tools, and `tools.enabled` the same list (a tool outside it
 * is not offered); the ceiling is `approvals.autoApprove` (the request's, and the agent's own default for that turn, so a default agent accepts it). The host sends it as metadata (`TRUSTED_WAKE_METADATA`); `withTrustedWake` of the sessions package lays it over the session's config.
 */
export function wakeMetadata(action: Action<typeof PluginReactionActionKind.AgentWake>): Readonly<Record<string, string>> {
  return { [TRUSTED_WAKE_METADATA]: JSON.stringify(wakeGrantOf(action)) };
}

/** The reference to the event a wake message carries: where to read, never what the record holds. */
export function eventReference(event: Pick<PluginEventRecord, "collection" | "recordId" | "seq" | "op">): { collection: string; record_id: string; seq: number; op: string } {
  return { collection: event.collection, record_id: event.recordId, seq: event.seq, op: event.op };
}

/** The bus-shaped event `deliverOnce` signs: its id is the plugin event id, so `webhook-id` and the idempotency key are that id. */
function busEventOf(event: PluginEventRecord): BusEvent {
  return { seq: event.seq, id: event.id, type: pluginDataEventType(event.plugin, event.collection, event.op), source: REACTION_EVENT_SOURCE, subject: event.recordId, time: event.occurredAt.toISOString(), data: {} };
}

export function createPluginReactionActions(deps: PluginReactionActionDeps): ReactionActions {
  const wakes = new Map<string, number[]>();

  const webhook: ReactionActionFn = async (reaction, event) => {
    const action = reaction.action as Action<typeof PluginReactionActionKind.Webhook>;
    const secret = await deps.secrets.get(action.secret_ref);
    if (secret === null) return { ok: false, error: "the signing secret of the reaction is gone" };
    const result = await deliverOnce({
      subscription: { id: reaction.id, url: action.url },
      secret,
      event: busEventOf(event),
      payload: toChangeEvent(event),
      idempotencyKey: event.id,
      now: deps.now,
      fetch: deps.fetch,
    });
    if (result.ok) return { ok: true };
    return { ok: false, error: result.error ?? "the delivery failed", ...(result.retryAfterMs ? { retryAfterMs: result.retryAfterMs } : {}) };
  };

  const automation: ReactionActionFn = async (reaction, event, ctx) => {
    const action = reaction.action as Action<typeof PluginReactionActionKind.Automation>;
    const caller = reactionCaller(reaction);
    try {
      const grant = await deps.getAutomationGrant({ caller, grantId: action.grant_id });
      if (grant.state.kind !== "approved") return { ok: false, error: `the automation grant is ${grant.state.kind}, not approved` };
      await deps.startAutomationRun({ caller, sessionId: grant.sessionId, requestId: ctx.dedupeKey, grantId: action.grant_id, inputs: toChangeEvent(event) as unknown as Record<string, unknown> });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };

  const agentWake: ReactionActionFn = async (reaction, event, ctx) => {
    const action = reaction.action as Action<typeof PluginReactionActionKind.AgentWake>;
    const now = deps.now();
    const recent = (wakes.get(reaction.id) ?? []).filter((at) => now - at < 60_000);
    if (recent.length >= REACTION_WAKES_PER_MINUTE) {
      wakes.set(reaction.id, recent);
      return { ok: false, error: `rate limit: ${REACTION_WAKES_PER_MINUTE} wakes a minute`, retryAfterMs: 60_000 - (now - recent[0]!) };
    }
    try {
      await deps.startWake({
        caller: reactionCaller(reaction),
        sessionId: action.session_id,
        message: `${action.template}\n\n${JSON.stringify(eventReference(event))}`,
        idempotencyKey: ctx.dedupeKey,
        metadata: wakeMetadata(action),
      });
      wakes.set(reaction.id, [...recent, now]);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };

  return { [PluginReactionActionKind.Webhook]: webhook, [PluginReactionActionKind.Automation]: automation, [PluginReactionActionKind.AgentWake]: agentWake };
}
