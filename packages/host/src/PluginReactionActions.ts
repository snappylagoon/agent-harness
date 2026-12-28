
import { AiCallerKind, AiCallerSchema, PluginReactionActionKind, type PluginReactionAction } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { pluginDataEventType } from "@agent-harness/event-bus";
import type { BusEvent } from "@agent-harness/event-bus";
import type { HostPluginData } from "./HostPluginData";
import type { ReactionActionFn, ReactionActions } from "@agent-harness/plugin-data";
import { TRUSTED_WAKE_METADATA } from "@agent-harness/sessions/services";
import type { PluginEventRecord, PluginReactionRecord } from "@agent-harness/sessions";
import { deliverOnce } from "@agent-harness/webhooks";
import type { FetchLike, SecretPort } from "@agent-harness/webhooks";

export const REACTION_WAKES_PER_MINUTE = 10;
export const REACTION_EVENT_SOURCE = "plugin_data";

type Action<K extends PluginReactionAction["kind"]> = Extract<PluginReactionAction, { kind: K }>;

export type PluginReactionActionDeps = {
  readonly secrets: SecretPort;
  readonly fetch: FetchLike;
  readonly now: () => number;
  readonly getAutomationGrant: (input: { caller: AiCaller; grantId: string }) => Promise<{ sessionId: string; state: { kind: string } }>;
  readonly startAutomationRun: (input: { caller: AiCaller; sessionId: string; requestId: string; grantId: string; inputs: Readonly<Record<string, unknown>> }) => Promise<unknown>;
  readonly startWake: (input: { caller: AiCaller; sessionId: string; message: string; idempotencyKey: string; metadata: Readonly<Record<string, string>> }) => Promise<unknown>;
};

export const reactionCaller = (reaction: Pick<PluginReactionRecord, "createdBy">): AiCaller => AiCallerSchema.parse({ id: reaction.createdBy, kind: AiCallerKind.Service });

export function wakeGrantOf(action: Action<typeof PluginReactionActionKind.AgentWake>): { readonly tools: readonly string[]; readonly access: Action<typeof PluginReactionActionKind.AgentWake>["access"] } {
  return { tools: [...action.tools], access: action.access };
}

export function wakeMetadata(action: Action<typeof PluginReactionActionKind.AgentWake>): Readonly<Record<string, string>> {
  return { [TRUSTED_WAKE_METADATA]: JSON.stringify(wakeGrantOf(action)) };
}

export function eventReference(event: Pick<PluginEventRecord, "collection" | "recordId" | "seq" | "op">): { collection: string; record_id: string; seq: number; op: string } {
  return { collection: event.collection, record_id: event.recordId, seq: event.seq, op: event.op };
}

function busEventOf(event: PluginEventRecord): BusEvent {
  return { seq: event.seq, id: event.id, type: pluginDataEventType(event.plugin, event.collection, event.op), source: REACTION_EVENT_SOURCE, subject: event.recordId, time: event.occurredAt.toISOString(), data: {} };
}

export function createPluginReactionActions(deps: PluginReactionActionDeps, data: HostPluginData): ReactionActions {
  const wakes = new Map<string, number[]>();

  const webhook: ReactionActionFn = async (reaction, event) => {
    const action = reaction.action as Action<typeof PluginReactionActionKind.Webhook>;
    const secret = await deps.secrets.get(action.secret_ref);
    if (secret === null) return { ok: false, error: "the signing secret of the reaction is gone" };
    const result = await deliverOnce({
      subscription: { id: reaction.id, url: action.url },
      secret,
      event: busEventOf(event),
      payload: data.toChangeEvent(event),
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
      await deps.startAutomationRun({ caller, sessionId: grant.sessionId, requestId: ctx.dedupeKey, grantId: action.grant_id, inputs: data.toChangeEvent(event) as unknown as Record<string, unknown> });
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
