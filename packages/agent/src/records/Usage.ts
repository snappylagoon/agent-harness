import { AiUsageSchema } from "@agent-harness/core/generation/index";
import type { AiUsage } from "@agent-harness/core/generation/index";

/** No tokens: where a spend starts. */
export const ZERO_USAGE: AiUsage = AiUsageSchema.parse({ inputTokens: 0, outputTokens: 0 });

/** The four token counts of `a` and `b` added (`units` are a call's own and are not summed). */
export function usageSum(a: AiUsage, b: AiUsage): AiUsage {
  return AiUsageSchema.parse({
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    ...(a.cacheWrite1hTokens === undefined && b.cacheWrite1hTokens === undefined
      ? {}
      : { cacheWrite1hTokens: (a.cacheWrite1hTokens ?? 0) + (b.cacheWrite1hTokens ?? 0) }),
  });
}

/** Every token a usage counts, cache reads and writes included. */
export function usageTotal(usage: AiUsage): number {
  return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
}
