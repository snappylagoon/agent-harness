
import { z } from "zod";

import { AiCallerSchema } from "../Caller";
import { AiUsageSnapshotSchema } from "./UsageSnapshot";
import type { AiUsageSnapshot } from "./UsageSnapshot";
import { AiCallErrorSchema } from "../Errors";
import type { AiCallError, AiCallErrorKind } from "../Errors";
import { AiMessageSchema, AiRole, aiMessageToolUses } from "../Messages";
import type { AiMessage } from "../Messages";

export const AiStopReason = {
  EndTurn: "end_turn",
  ToolUse: "tool_use",
  MaxTokens: "max_tokens",
  ContextWindow: "context_window",
  StopSequence: "stop_sequence",
  ContentFilter: "content_filter",
  Refusal: "refusal",
} as const;
export type AiStopReason = (typeof AiStopReason)[keyof typeof AiStopReason];
export const AiStopReasonSchema = z.enum(AiStopReason);

export const AiUsageUnitSchema = z
  .strictObject({
    kind: z.string().min(1),
    quantity: z.number().min(0),
    unit: z.string().min(1),
    detail: z.string().nullable().default(null),
    partIndex: z.number().int().min(0).nullable().default(null),
  })
  .readonly();
export type AiUsageUnit = z.infer<typeof AiUsageUnitSchema>;

export const AiUsageSchema = z
  .strictObject({
    inputTokens: z.number().int().min(0),
    outputTokens: z.number().int().min(0),
    cacheReadTokens: z.number().int().min(0).default(0),
    cacheWriteTokens: z.number().int().min(0).default(0),
    cacheWrite1hTokens: z.number().int().min(0).optional(),
    units: z.array(AiUsageUnitSchema).readonly().default(() => []),
    reasoningTokens: z.number().int().min(0).optional(),
    cost: z.number().min(0).optional(),
  })
  .readonly();
export type AiUsage = z.infer<typeof AiUsageSchema>;

export const AiRuntimeUpdateSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("usage"), used: z.number().int().nonnegative(), window: z.number().int().positive().nullable() }),
  z.strictObject({ kind: z.literal("settings"), model: z.string().optional(), reasoning: z.string().nullable().optional(),
    /** `model` is what the requested name resolved to (an alias), not a change of model. */
    resolved: z.boolean().optional() }),
  z.strictObject({ kind: z.literal("window"), model: z.string(), window: z.number().int().positive() }),
  z.strictObject({ kind: z.literal("compacting") }),
  z.strictObject({ kind: z.literal("compaction_failed") }),
  z.strictObject({ kind: z.literal("compacted"), after: z.number().int().nonnegative().optional(), before: z.number().int().nonnegative().nullable() }),
]);
export type AiRuntimeUpdate = z.infer<typeof AiRuntimeUpdateSchema>;

/**
 * The latest request's prompt size and the context window a harness reported with it, apart from the billed usage:
 * `inputTokens` is the full prompt of that one request (cached input counted once) and `windowTokens` the effective
 * window of the model that served it. `route` (the model address / route it ran on) and `harnessSessionId` (the
 * harness's own session or thread id) are the identity that lets a reader reject a stale measurement.
 */
const ContextCount = z.number().int().min(0);
const ContextWindowCount = ContextCount.nullable().default(null);

export const AiContextMeasurementSchema = z
  .strictObject({
    inputTokens: ContextCount,
    windowTokens: ContextWindowCount,
    route: z.string().nullable().default(null),
    harnessSessionId: z.string().nullable().default(null),
  })
  .readonly();
export type AiContextMeasurement = z.infer<typeof AiContextMeasurementSchema>;

export function cacheHitRate(usage: Pick<AiUsage, "inputTokens" | "cacheReadTokens" | "cacheWriteTokens">): number {
  const total = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  return total === 0 ? 0 : usage.cacheReadTokens / total;
}

/** Canonical request sent to the selected binding; never provider-observed execution. */
export const AiDispatchedRequestSchema = z.strictObject({
  model: z.string().min(1),
  reasoning: z.string().nullable(),
}).readonly();
export type AiDispatchedRequest = z.infer<typeof AiDispatchedRequestSchema>;

export const AiTurnSchema = z
  .strictObject({
    message: AiMessageSchema,
    stopReason: AiStopReasonSchema,
    usage: AiUsageSchema,
    usageSnapshot: AiUsageSnapshotSchema.optional(),
    caller: AiCallerSchema.nullable().default(null),
    providerStopReason: z.string().min(1).optional(),
    dispatchedRequest: AiDispatchedRequestSchema.optional(),
    logprobs: z.unknown().optional(),
    dropped: z.array(z.strictObject({ field: z.string().min(1), reason: z.string() })).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.message.role !== AiRole.ASSISTANT) {
      ctx.addIssue({ code: "custom", message: "a generation's message is always from the assistant" });
    }
    if (value.stopReason === AiStopReason.ToolUse && aiMessageToolUses(value.message).length === 0) {
      ctx.addIssue({ code: "custom", message: "stop_reason tool_use with no tool_use content" });
    }
  })
  .readonly();
export type AiTurn = z.infer<typeof AiTurnSchema>;

export type AiCallResult = AiTurn | AiCallError;

export function isAiCallError(value: unknown): value is AiCallError {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    "retryable" in value &&
    "kind" in value &&
    !("stopReason" in value)
  );
}

export function isAiTurn(value: unknown): value is AiTurn {
  return typeof value === "object" && value !== null && "stopReason" in value && "usage" in value && "message" in value;
}

export function aiCallError(fields: {
  readonly kind: AiCallErrorKind;
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly partial?: AiMessage | null;
  readonly status?: number;
  readonly errorType?: string;
  readonly retryAfterMs?: number;
  readonly providerStopReason?: string;
  readonly usageSnapshot?: AiUsageSnapshot;
}): AiCallError {
  return AiCallErrorSchema.parse({ ...fields, partial: fields.partial ?? null });
}
