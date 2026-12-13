import { z } from "zod";

import { AiMessageSchema } from "./Messages";

/**
 * `AiCallError`: what `generate` returns when there is no generation. A value, not an exception: the loop above needs
 * to record a failure, and an exception that must be caught to be stored is a worse shape than a return.
 */
export const AiCallErrorKind = {
  /** Timeout, connection, 5xx: retried. */
  Transport: "transport",
  /** 429, capacity: retried. */
  Throttle: "throttle",
  /** 4xx, schema, too many tokens: not retried. */
  Request: "request",
  /** Provider withheld output: not retried. */
  ContentFilter: "content_filter",
  /** The caller stopped the call: not retried. */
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

/**
 * `retryable` is stated, not derived from `kind`: the binding that classified the failure knows whether another
 * attempt can help, and the loop above only reads the flag. `partial` is a canceled stream's text and reasoning so far;
 * for `output_truncated`, the cut-off tool call alone, with an empty input; `null` for every other error.
 */
export const AiCallErrorSchema = z
  .strictObject({
    kind: AiCallErrorKindSchema,
    code: z.string().min(1),
    message: z.string(),
    retryable: z.boolean(),
    partial: AiMessageSchema.nullable().default(null),
    // The HTTP status and the chat shape's `error_type` the failure came with, when it had them.
    status: z.number().int().optional(),
    errorType: z.string().min(1).optional(),
  })
  .readonly();
export type AiCallError = z.infer<typeof AiCallErrorSchema>;
