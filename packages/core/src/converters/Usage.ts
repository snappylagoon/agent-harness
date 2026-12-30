
import { zChatUsage } from "@agent-harness/openrouter";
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
  const reasoning = usage.reasoningTokens ?? 0;
  const prompt = usage.inputExcludesCache ? usage.inputTokens + read + write : usage.inputTokens;
  const completion = usage.reasoningInCompletion ? usage.outputTokens : usage.outputTokens + reasoning;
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
  return {
    inputTokens: Math.max(0, usage.prompt_tokens - read - write),
    outputTokens: usage.completion_tokens,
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
