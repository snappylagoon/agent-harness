import { z } from "zod";

/** Cumulative normalized provider facts; missing counts remain unknown. Not an additional charge. */
export const AiUsageSnapshotSchema = z.strictObject({
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  estimatedCost: z.strictObject({ amount: z.number().finite().nonnegative(), currency: z.string().min(1) }).readonly().optional(),
}).readonly();
export type AiUsageSnapshot = z.infer<typeof AiUsageSnapshotSchema>;
