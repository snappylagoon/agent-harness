/**
 * Reactions (docs/PLUGIN_DATA.md, "Reactions"): a user binds a change of a plugin collection to an action. This file holds the
 * wire types, the pure validator of a binding, the filter evaluator and the delivery state machine. Nothing here touches storage.
 *
 * Delivery lifecycle (one owner: `reduceDelivery`):
 *
 * | state     | attempt_succeeded | attempt_failed                                   | retry_requested        |
 * |-----------|-------------------|--------------------------------------------------|------------------------|
 * | pending   | delivered         | pending (attempts + 1, next_attempt_at) or dead  | pending (stale: kept)  |
 * | delivered | delivered (stale) | delivered (stale)                                | delivered (stale)      |
 * | dead      | dead (stale)      | dead (stale)                                     | pending, attempts 0    |
 */

import { assertNever } from "@agent-harness/protocol/Never";
import type { PluginChangeEvent } from "./Events";
import { PluginChangeOp } from "./Events";
import { PLUGIN_DATA_FILTER_LIMITS, PluginDataFilterCombinator, PluginDataFilterOp } from "./Filter";
import type { PluginDataFilterError, PluginDataScalar } from "./Filter";

export const PluginReactionActionKind = { Automation: "automation", Webhook: "webhook", AgentWake: "agent_wake" } as const;
export type PluginReactionActionKind = (typeof PluginReactionActionKind)[keyof typeof PluginReactionActionKind];

export const PluginReactionDeliveryState = { Pending: "pending", Delivered: "delivered", Dead: "dead" } as const;
export type PluginReactionDeliveryState = (typeof PluginReactionDeliveryState)[keyof typeof PluginReactionDeliveryState];

/** The most a woken agent may do: the same words as the tool access levels of the agent package. */
export const PluginReactionAccess = { Read: "read", Write: "write", Delete: "delete" } as const;
export type PluginReactionAccess = (typeof PluginReactionAccess)[keyof typeof PluginReactionAccess];

/** How many reactions deep a write may be: a write made by a reaction has `depth + 1`, and an event at this depth wakes nothing. */
export const MAX_REACTION_DEPTH = 4;
export const DEFAULT_REACTION_MAX_ATTEMPTS = 5;
/** Seconds to wait after the 1st, 2nd, ... failed attempt; the last step repeats. */
export const DEFAULT_REACTION_BACKOFF_SECONDS: readonly number[] = [10, 60, 300, 1800];

/** The action. The binding is the approval: an `agent_wake` turn never asks for a permission, it gets exactly `tools` up to `access`. */
export type PluginReactionAction =
  | { readonly kind: typeof PluginReactionActionKind.Automation; readonly grant_id: string; readonly script_id?: string }
  | { readonly kind: typeof PluginReactionActionKind.Webhook; readonly url: string; readonly secret_ref: string }
  | {
      readonly kind: typeof PluginReactionActionKind.AgentWake;
      readonly session_id: string;
      readonly template: string;
      /** Exact tool names; the empty list is a wake with no tools. */
      readonly tools: readonly string[];
      readonly access: PluginReactionAccess;
    };

/** A leaf of a reaction filter: the leaf ops of the collection filter, over the event (no declared types: the value decides). */
export type PluginReactionFilter =
  | { readonly field: string; readonly op: PluginDataFilterOp; readonly value?: PluginDataScalar | readonly PluginDataScalar[] }
  | { readonly and: readonly PluginReactionFilter[] }
  | { readonly or: readonly PluginReactionFilter[] }
  | { readonly not: PluginReactionFilter };

export type PluginReactionBinding = {
  id: string;
  tenant: string;
  plugin: string;
  collection: string;
  /** Both null: every scope of the collection. */
  scope_kind: string | null;
  scope_id: string | null;
  ops: readonly PluginChangeOp[];
  filter: PluginReactionFilter | null;
  action: PluginReactionAction;
  enabled: boolean;
  max_attempts: number;
  backoff_seconds: readonly number[];
  created_by: string;
  created_at: string;
  /** The seq of the last event the dispatcher looked at. */
  cursor_seq: number;
};

/** What a user sends to bind; the rest is set by the host. */
export type PluginReactionInput = Pick<PluginReactionBinding, "plugin" | "collection" | "ops" | "action"> &
  Partial<Pick<PluginReactionBinding, "scope_kind" | "scope_id" | "filter" | "enabled" | "max_attempts" | "backoff_seconds">>;

export type PluginReactionError = { readonly path: string; readonly message: string };
export type PluginReactionParse = { readonly ok: true; readonly value: Required<PluginReactionInput> } | { readonly ok: false; readonly errors: readonly PluginReactionError[] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const OPS: ReadonlySet<string> = new Set(Object.values(PluginChangeOp));
const FILTER_OPS: ReadonlySet<string> = new Set(Object.values(PluginDataFilterOp));
const ACCESS: ReadonlySet<string> = new Set(Object.values(PluginReactionAccess));

function parseFilter(raw: unknown, path: string, errors: PluginDataFilterError[], budget: { nodes: number }, depth: number): PluginReactionFilter | null {
  budget.nodes += 1;
  if (!isRecord(raw) || depth > PLUGIN_DATA_FILTER_LIMITS.maxDepth || budget.nodes > PLUGIN_DATA_FILTER_LIMITS.maxNodes) {
    errors.push({ path, message: "a filter node is an object within the depth and node limits" });
    return null;
  }
  for (const key of [PluginDataFilterCombinator.And, PluginDataFilterCombinator.Or] as const) {
    const list = raw[key];
    if (list !== undefined) {
      if (!Array.isArray(list) || list.length === 0) {
        errors.push({ path: `${path}.${key}`, message: "needs a non-empty list" });
        return null;
      }
      const nodes = list.map((node, index) => parseFilter(node, `${path}.${key}[${index}]`, errors, budget, depth + 1));
      return nodes.some((node) => node === null) ? null : ({ [key]: nodes } as unknown as PluginReactionFilter);
    }
  }
  if (raw[PluginDataFilterCombinator.Not] !== undefined) {
    const inner = parseFilter(raw[PluginDataFilterCombinator.Not], `${path}.not`, errors, budget, depth + 1);
    return inner === null ? null : { not: inner };
  }
  const { field, op, value } = raw;
  if (!isText(field) || typeof op !== "string" || !FILTER_OPS.has(op)) {
    errors.push({ path, message: "a leaf needs a field and one of the filter ops" });
    return null;
  }
  const scalar = (item: unknown): boolean => ["string", "number", "boolean"].includes(typeof item);
  const valueOk =
    op === PluginDataFilterOp.Exists ? value === undefined || typeof value === "boolean"
    : op === PluginDataFilterOp.In ? Array.isArray(value) && value.length <= PLUGIN_DATA_FILTER_LIMITS.maxInList && value.every(scalar)
    : scalar(value);
  if (!valueOk) {
    errors.push({ path: `${path}.value`, message: `the value does not fit op '${op}'` });
    return null;
  }
  return { field, op: op as PluginDataFilterOp, ...(value === undefined ? {} : { value: value as PluginDataScalar | readonly PluginDataScalar[] }) };
}

function parseAction(raw: unknown, errors: PluginReactionError[]): PluginReactionAction | null {
  const bad = (path: string, message: string): null => {
    errors.push({ path: `action${path}`, message });
    return null;
  };
  if (!isRecord(raw)) return bad("", "must be an object");
  switch (raw.kind) {
    case PluginReactionActionKind.Automation:
      if (!isText(raw.grant_id)) return bad(".grant_id", "must be a non-empty text");
      return { kind: raw.kind, grant_id: raw.grant_id, ...(isText(raw.script_id) ? { script_id: raw.script_id } : {}) };
    case PluginReactionActionKind.Webhook:
      if (!isText(raw.url) || !/^https?:\/\//.test(raw.url)) return bad(".url", "must be an http or https URL");
      if (!isText(raw.secret_ref)) return bad(".secret_ref", "must be a non-empty text");
      return { kind: raw.kind, url: raw.url, secret_ref: raw.secret_ref };
    case PluginReactionActionKind.AgentWake: {
      if (!isText(raw.session_id)) return bad(".session_id", "must be a non-empty text");
      if (!isText(raw.template)) return bad(".template", "must be a non-empty text");
      if (!Array.isArray(raw.tools) || !raw.tools.every(isText)) return bad(".tools", "must be a list of exact tool names (it may be empty): the binding is the approval");
      if (typeof raw.access !== "string" || !ACCESS.has(raw.access)) return bad(".access", "must be read, write or delete: the binding is the approval");
      return { kind: raw.kind, session_id: raw.session_id, template: raw.template, tools: [...new Set(raw.tools as string[])], access: raw.access as PluginReactionAccess };
    }
    default:
      return bad(".kind", "must be automation, webhook or agent_wake");
  }
}

/** Validate a binding request. It never throws: it returns the normalized input (defaults filled) or every error. */
export function parseReactionBinding(raw: unknown): PluginReactionParse {
  const errors: PluginReactionError[] = [];
  if (!isRecord(raw)) return { ok: false, errors: [{ path: "", message: "must be an object" }] };
  if (!isText(raw.plugin)) errors.push({ path: "plugin", message: "must be a non-empty text" });
  if (!isText(raw.collection)) errors.push({ path: "collection", message: "must be a non-empty text" });
  const ops = Array.isArray(raw.ops) ? raw.ops : [];
  if (ops.length === 0 || !ops.every((op) => typeof op === "string" && OPS.has(op))) errors.push({ path: "ops", message: "must be a non-empty list of create, update or delete" });
  const scopeKind = raw.scope_kind ?? null;
  const scopeId = raw.scope_id ?? null;
  if ((scopeKind !== null && !isText(scopeKind)) || (scopeId !== null && !isText(scopeId)) || (scopeId !== null && scopeKind === null)) {
    errors.push({ path: "scope_id", message: "scope_kind and scope_id are text; scope_id needs scope_kind" });
  }
  let filter: PluginReactionFilter | null = null;
  if (raw.filter !== undefined && raw.filter !== null) {
    const found: PluginDataFilterError[] = [];
    filter = parseFilter(raw.filter, "filter", found, { nodes: 0 }, 1);
    errors.push(...found);
  }
  const action = parseAction(raw.action, errors);
  const maxAttempts = raw.max_attempts ?? DEFAULT_REACTION_MAX_ATTEMPTS;
  if (!Number.isInteger(maxAttempts) || (maxAttempts as number) < 1 || (maxAttempts as number) > 20) errors.push({ path: "max_attempts", message: "must be an integer from 1 to 20" });
  const backoff = raw.backoff_seconds ?? DEFAULT_REACTION_BACKOFF_SECONDS;
  if (!Array.isArray(backoff) || backoff.length === 0 || !backoff.every((step) => Number.isFinite(step) && step >= 0)) errors.push({ path: "backoff_seconds", message: "must be a non-empty list of seconds" });
  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") errors.push({ path: "enabled", message: "must be a boolean" });
  if (errors.length > 0 || action === null) return { ok: false, errors };
  return {
    ok: true,
    value: {
      plugin: raw.plugin as string,
      collection: raw.collection as string,
      ops: [...new Set(ops as PluginChangeOp[])],
      action,
      scope_kind: scopeKind as string | null,
      scope_id: scopeId as string | null,
      filter,
      enabled: raw.enabled !== false,
      max_attempts: maxAttempts as number,
      backoff_seconds: backoff as number[],
    },
  };
}

/** The value a filter field names in an event: `before.x`, `after.x`, or `x` (the after image, else the before image on a delete). */
function eventValue(event: Pick<PluginChangeEvent, "before" | "after">, field: string): unknown {
  if (field.startsWith("before.")) return event.before?.[field.slice(7)];
  if (field.startsWith("after.")) return event.after?.[field.slice(6)];
  const image = event.after ?? event.before;
  return image?.[field];
}

function leaf(event: Pick<PluginChangeEvent, "before" | "after" | "changed">, node: Extract<PluginReactionFilter, { field: string }>): boolean {
  const { field, op, value } = node;
  // `changed` names the fields that differ: eq and in test membership
  if (field === "changed") {
    const changed = event.changed ?? [];
    if (op === PluginDataFilterOp.In) return Array.isArray(value) && value.some((name) => changed.includes(String(name)));
    return op === PluginDataFilterOp.Eq ? changed.includes(String(value)) : op === PluginDataFilterOp.Ne ? !changed.includes(String(value)) : false;
  }
  const actual = eventValue(event, field);
  if (op === PluginDataFilterOp.Exists) return (actual !== undefined && actual !== null) === (value !== false);
  if (actual === undefined || actual === null) return op === PluginDataFilterOp.Ne;
  switch (op) {
    case PluginDataFilterOp.Eq:
      return actual === value;
    case PluginDataFilterOp.Ne:
      return actual !== value;
    case PluginDataFilterOp.Lt:
      return (actual as number) < (value as number);
    case PluginDataFilterOp.Lte:
      return (actual as number) <= (value as number);
    case PluginDataFilterOp.Gt:
      return (actual as number) > (value as number);
    case PluginDataFilterOp.Gte:
      return (actual as number) >= (value as number);
    case PluginDataFilterOp.In:
      return Array.isArray(value) && value.includes(actual as PluginDataScalar);
    case PluginDataFilterOp.Prefix:
      return typeof actual === "string" && typeof value === "string" && actual.startsWith(value);
    default:
      return assertNever(op, "filter op");
  }
}

/**
 * Whether the event matches the filter. A null filter matches. It runs in the dispatcher over the event's `before`, `after` and
 * `changed`, never in SQL (an event is not a row); the leaf ops are those of the collection filter (`PluginDataFilterOp`).
 */
export function evaluateReactionFilter(filter: PluginReactionFilter | null, event: Pick<PluginChangeEvent, "before" | "after" | "changed">): boolean {
  if (filter === null) return true;
  if ("and" in filter) return filter.and.every((node) => evaluateReactionFilter(node, event));
  if ("or" in filter) return filter.or.some((node) => evaluateReactionFilter(node, event));
  if ("not" in filter) return !evaluateReactionFilter(filter.not, event);
  return leaf(event, filter);
}

/** Loop guard: the depth of a write made by a reaction that handled `event`. */
export function nextDepth(event: Pick<PluginChangeEvent, "depth">): number {
  return event.depth + 1;
}

/** Whether a reaction may handle the event: an event at `MAX_REACTION_DEPTH` or deeper is a loop and wakes nothing. */
export function canReact(event: Pick<PluginChangeEvent, "depth">): boolean {
  return event.depth < MAX_REACTION_DEPTH;
}

/** The retry bookkeeping of a delivery: `next_attempt_at` is epoch milliseconds, set while the delivery is pending; `last_error` is why the last attempt failed. */
export type PluginReactionRetry = {
  readonly next_attempt_at: number | null;
  readonly last_error: string | null;
};

/** One delivery of one event to one reaction. */
export type PluginReactionDelivery = PluginReactionRetry & {
  readonly state: PluginReactionDeliveryState;
  readonly attempts: number;
};

export const PluginReactionDeliveryEventKind = { AttemptSucceeded: "attempt_succeeded", AttemptFailed: "attempt_failed", RetryRequested: "retry_requested" } as const;
export type PluginReactionDeliveryEventKind = (typeof PluginReactionDeliveryEventKind)[keyof typeof PluginReactionDeliveryEventKind];

export type PluginReactionDeliveryEvent =
  | { readonly kind: typeof PluginReactionDeliveryEventKind.AttemptSucceeded }
  | { readonly kind: typeof PluginReactionDeliveryEventKind.AttemptFailed; readonly error: string; readonly now: number }
  | { readonly kind: typeof PluginReactionDeliveryEventKind.RetryRequested; readonly now: number };

export type PluginReactionPolicy = { readonly max_attempts: number; readonly backoff_seconds: readonly number[] };

/** The delivery after the event. An event that does not apply in the state (stale) returns the delivery unchanged. */
export function reduceDelivery(delivery: PluginReactionDelivery, event: PluginReactionDeliveryEvent, policy: PluginReactionPolicy): PluginReactionDelivery {
  const K = PluginReactionDeliveryEventKind;
  switch (event.kind) {
    case K.AttemptSucceeded:
      return delivery.state === PluginReactionDeliveryState.Pending ? { state: PluginReactionDeliveryState.Delivered, attempts: delivery.attempts + 1, next_attempt_at: null, last_error: null } : delivery;
    case K.AttemptFailed: {
      if (delivery.state !== PluginReactionDeliveryState.Pending) return delivery;
      const attempts = delivery.attempts + 1;
      if (attempts >= policy.max_attempts) return { state: PluginReactionDeliveryState.Dead, attempts, next_attempt_at: null, last_error: event.error };
      const step = policy.backoff_seconds[Math.min(delivery.attempts, policy.backoff_seconds.length - 1)] ?? 0;
      return { state: PluginReactionDeliveryState.Pending, attempts, next_attempt_at: event.now + step * 1000, last_error: event.error };
    }
    case K.RetryRequested:
      return delivery.state === PluginReactionDeliveryState.Dead ? { state: PluginReactionDeliveryState.Pending, attempts: 0, next_attempt_at: event.now, last_error: delivery.last_error } : delivery;
    default:
      return assertNever(event, "delivery event");
  }
}
