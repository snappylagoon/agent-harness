import { z } from "zod";

import { AiMessageSchema } from "./Messages";
import { AiUsageSnapshotSchema } from "./generation/UsageSnapshot";

export const AiCallErrorKind = {
  Transport: "transport",
  Throttle: "throttle",
  Request: "request",
  ContentFilter: "content_filter",
  Canceled: "canceled",
} as const;
export type AiCallErrorKind = (typeof AiCallErrorKind)[keyof typeof AiCallErrorKind];

export const AiCallErrorKindSchema = z.enum([
  AiCallErrorKind.Transport,
  AiCallErrorKind.Throttle,
  AiCallErrorKind.Request,
  AiCallErrorKind.ContentFilter,
  AiCallErrorKind.Canceled,
]);

export const AiCallErrorSchema = z
  .strictObject({
    kind: AiCallErrorKindSchema,
    code: z.string().min(1),
    message: z.string(),
    retryable: z.boolean(),
    partial: AiMessageSchema.nullable().default(null),
    status: z.number().int().optional(),
    errorType: z.string().min(1).optional(),
    retryAfterMs: z.number().finite().nonnegative().optional(),
    providerStopReason: z.string().min(1).optional(),
    usageSnapshot: AiUsageSnapshotSchema.optional(),
  })
  .readonly();
export type AiCallError = z.infer<typeof AiCallErrorSchema>;
