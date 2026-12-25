import type { Init } from "./Init";


export const TURN_REST = "turn-rest";

export const TOKEN_KINDS = ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"] as const;
export const TOKEN = "token";

export type SessionMessageUsage = {
  turnId: string;
  messageId: string;
  tenant: string;
  sessionId: string;
  purpose: string;
  step: number;
  model: string;
  provider: string | null;
  node: string | null;
  stopReason: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  latencyMs: number | null;
  costUsd: string | null;
  priced: boolean;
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
  seq: number;
  kind: string;
  quantity: string;
  unit: string;
  detail: string | null;
  partIndex: number | null;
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

export type SessionContextComponent = {
  kind: string;
  name: string | null;
  tokens: number;
  estimatedTokens: number;
  costUsd: string | null;
};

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
  estimatedTokens: number;
  outputTokens: number;
  inputCostUsd: string | null;
  outputCostUsd: string | null;
  components: SessionContextComponent[];
  promptDigest: string | null;
  /** The context window the harness reported with this request; null when it reported none. */
  windowTokens: number | null;
  /** The model address or route the request ran on, for matching a runtime window to the current selection. */
  route: string | null;
  /** The harness's own session or thread id that served the request. */
  harnessSessionId: string | null;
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
    promptDigest: null,
    windowTokens: null,
    route: null,
    harnessSessionId: null,
    createdAt: null,
    ...init,
  };
}
