
import { zChatUsage } from "@agent-harness/openrouter";
import { normalizeUsage } from "@snappylagoon/ai/usage";
import type { z } from "zod";

import type { AiUsage } from "../generation/Result";

export type ChatUsage = z.infer<typeof zChatUsage>;

export type ProviderUsage = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly reasoningTokens?: number;
  readonly cost?: number;
  readonly inputExcludesCache: boolean;
  readonly reasoningInCompletion: boolean;
};

export function normaliseUsage(usage: ProviderUsage): ChatUsage {
  const read = usage.cacheReadTokens ?? 0;
  const write = usage.cacheWriteTokens ?? 0;
  const normalized = normalizeUsage(usage);
  // Preserve the provider's wire prompt even if its cache counts exceed it.
  const prompt = usage.inputExcludesCache ? usage.inputTokens + read + write : usage.inputTokens;
  const completion = normalized.outputTokens ?? 0;
  const result: ChatUsage = { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
  if (usage.cacheReadTokens !== undefined || usage.cacheWriteTokens !== undefined) {
    result.prompt_tokens_details = { cached_tokens: read, cache_write_tokens: write };
  }
  if (usage.reasoningTokens !== undefined) {
    result.completion_tokens_details = { reasoning_tokens: usage.reasoningTokens };
  }
  if (usage.cost !== undefined) {
    result.cost = usage.cost;
  }
  return result;
}

export function usageFromChat(usage: ChatUsage): AiUsage {
  const read = usage.prompt_tokens_details?.cached_tokens ?? 0;
  const write = usage.prompt_tokens_details?.cache_write_tokens ?? 0;
  const reasoning = usage.completion_tokens_details?.reasoning_tokens;
  const normalized = normalizeUsage({
    inputTokens: usage.prompt_tokens,
    outputTokens: usage.completion_tokens,
    cacheReadTokens: read,
    cacheWriteTokens: write,
    inputExcludesCache: false,
    reasoningInCompletion: true,
  });
  return {
    inputTokens: normalized.inputTokens ?? 0,
    outputTokens: normalized.outputTokens ?? 0,
    cacheReadTokens: read,
    cacheWriteTokens: write,
    units: [],
    ...(reasoning === undefined || reasoning === null ? {} : { reasoningTokens: reasoning }),
    ...(usage.cost === undefined || usage.cost === null ? {} : { cost: usage.cost }),
  };
}

export function usageToChat(usage: AiUsage): ChatUsage {
  return normaliseUsage({
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    ...(usage.reasoningTokens === undefined ? {} : { reasoningTokens: usage.reasoningTokens }),
    ...(usage.cost === undefined ? {} : { cost: usage.cost }),
    inputExcludesCache: true,
    reasoningInCompletion: true,
  });
}
