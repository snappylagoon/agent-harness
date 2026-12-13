import type { Init } from "./Init";

/**
 * What each generated message used and cost: a header per message, and line items for what was billed.
 *
 *     SessionMessageUsage   one per message the model generated in a turn (the turn's answer: purpose `turn`) and one per attempt of an
 *                           operation's run (purpose the operation's id: a title, a summary, a permission check), with the provider and model that answered, the four token
 *                           counts and the cost: the sum of its items, null while any item is unpriced (never a silent $0)
 *     SessionUsageItem      one per kind billed for that message: input, output, cache read and cache write tokens
 *                           today; an image or seconds of audio tomorrow, naming the content part it paid for
 *
 * A message's cost comes from its model's offering pricing (`priceId` is `catalogue` when it did); a model with none is
 * unpriced (`costUsd` null). Usage is a ledger: it outlives the session it was spent in (a deletion), so a tenant's totals
 * stay true.
 *
 * Money is a decimal string (`AiDecimal`, see `agent/records/Money`), as in every record: never a float.
 */

/**
 * The message id of a turn's spend that no generated message accounted for (a harness that reports its usage only at the end): one
 * row of purpose `turn`, recomputed when the turn ends again. There is no purpose for spend that belongs to nothing.
 */
export const TURN_REST = "turn-rest";

/** The token kinds every message bills, in the order its items are numbered. */
export const TOKEN_KINDS = ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"] as const;
export const TOKEN = "token";

export type SessionMessageUsage = {
  turnId: string;
  /** The generated message (`AiMessage.id`): in the transcript for the turn's own answers. */
  messageId: string;
  tenant: string;
  sessionId: string;
  /** `turn` (the turn's own calls), or an operation's id (`title.generate` ...): `TURN_PURPOSE` and `operationPurpose` of core. The embedder's `memory_embedding` is the one other. */
  purpose: string;
  step: number;
  /** The model that answered, as the provider names it. */
  model: string;
  /** The provider of the address the call went to: `bedrock-eu`, `ollama` ... */
  provider: string | null;
  node: string | null;
  stopReason: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  latencyMs: number | null;
  /** The sum of its items; null while any of them is unpriced. */
  costUsd: string | null;
  priced: boolean;
  /** When it was generated: the price in force then is the one charged. */
  at: Date;
  createdAt: Date | null;
};

export function newSessionMessageUsage(
  init: Init<SessionMessageUsage, "turnId" | "messageId" | "tenant" | "sessionId" | "purpose" | "step" | "model" | "at">,
): SessionMessageUsage {
  return {
    provider: null,
    node: null,
    stopReason: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    latencyMs: null,
    costUsd: null,
    priced: false,
    createdAt: null,
    ...init,
  };
}

export type SessionUsageItem = {
  turnId: string;
  messageId: string;
  /** Its place among the message's items. */
  seq: number;
  /** `input_tokens` ... or an `AiUsageUnit.kind`. */
  kind: string;
  /** A decimal string. */
  quantity: string;
  /** `token`, `image`, `second` ... */
  unit: string;
  /** What sets the price within a kind: `1024x1024`. */
  detail: string | null;
  /** The content part it paid for; null for the message's tokens. */
  partIndex: number | null;
  /** `catalogue` when the offering's pricing priced it; null: unpriced. */
  priceId: string | null;
  costUsd: string | null;
};

export function newSessionUsageItem(
  init: Init<SessionUsageItem, "turnId" | "messageId" | "seq" | "kind" | "quantity" | "unit">,
): SessionUsageItem {
  return {
    detail: null,
    partIndex: null,
    priceId: null,
    costUsd: null,
    ...init,
  };
}

/** One part of a call's request: what it is, what it is called, and its tokens (see `SessionMessageContext`). */
export type SessionContextComponent = {
  /** `ContextKind` of core: `system`, `skill`, `instructions`, `memory_recall`, `tool_definition`, `user`, `assistant` ... */
  kind: string;
  /** A skill, a tool, a medium; null when the kind says it all. */
  name: string | null;
  /** The part's share of the request's tokens: the estimate scaled to what the provider counted, when it counted. */
  tokens: number;
  /** What the rough count said, before any scaling. */
  estimatedTokens: number;
  /** The part's share of the request's input cost (a decimal string); null while the call is unpriced. */
  costUsd: string | null;
};

/**
 * What one model call's request was made of, stored with its usage so it outlives the trace store (which is optional):
 * `SessionMessageUsage` says what the call billed, this says what it was billed for. One row per generated message that
 * has a composition (the engine's `model.requested` carries it; a message recorded without one, an embedding or a memory
 * resolution, has none).
 *
 * `inputTokens` is the request's size: the provider's own count (`input_tokens` plus the cache tokens) when `reported`,
 * else the sum of the estimates. The components add up to it exactly. `inputCostUsd` is what those input tokens cost,
 * shared among the components by their tokens; `outputCostUsd` is the output tokens' cost, listed apart; together they are
 * the call's cost.
 */
export type SessionMessageContext = {
  turnId: string;
  messageId: string;
  tenant: string;
  sessionId: string;
  purpose: string;
  step: number;
  model: string;
  reported: boolean;
  inputTokens: number;
  /** The rough count of the whole request. */
  estimatedTokens: number;
  outputTokens: number;
  inputCostUsd: string | null;
  outputCostUsd: string | null;
  components: SessionContextComponent[];
  at: Date;
  createdAt: Date | null;
};

export function newSessionMessageContext(
  init: Init<SessionMessageContext, "turnId" | "messageId" | "tenant" | "sessionId" | "purpose" | "step" | "model" | "at">,
): SessionMessageContext {
  return {
    reported: false,
    inputTokens: 0,
    estimatedTokens: 0,
    outputTokens: 0,
    inputCostUsd: null,
    outputCostUsd: null,
    components: [],
    createdAt: null,
    ...init,
  };
}
