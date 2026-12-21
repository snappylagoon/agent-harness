import { z } from "zod";

import { newId } from "../Ids";

import { ENDPOINT_KIND_LIST, OPERATION_IDS, OPERATIONS } from "./Names";
import type { EndpointKind, OperationId } from "./Names";


export const OperationTrigger = {
  Turn: "turn",
  Afterwards: "afterwards",
  Alongside: "alongside",
  Manual: "manual",
  Background: "background",
  ToolCall: "tool_call",
} as const;
export type OperationTrigger = (typeof OperationTrigger)[keyof typeof OperationTrigger];
export const OPERATION_TRIGGERS = Object.freeze(Object.values(OperationTrigger)) as readonly OperationTrigger[];

export const OperationRunStatus = {
  Ok: "ok",
  Failed: "failed",
  Skipped: "skipped",
  Escalated: "escalated",
} as const;
export type OperationRunStatus = (typeof OperationRunStatus)[keyof typeof OperationRunStatus];
export const OPERATION_RUN_STATUSES = Object.freeze(Object.values(OperationRunStatus)) as readonly OperationRunStatus[];

export const OperationSkipReason = {
  Disabled: "disabled",
  BudgetSpent: "budget_spent",
  NotNeeded: "not_needed",
  NoInput: "no_input",
  NoExecutor: "no_executor",
  Canceled: "canceled",
} as const;
export type OperationSkipReason = (typeof OperationSkipReason)[keyof typeof OperationSkipReason];
export const OPERATION_SKIP_REASONS = Object.freeze(Object.values(OperationSkipReason)) as readonly OperationSkipReason[];

export const OperationDecidedBy = {
  Executor: "executor",
  Person: "person",
} as const;
export type OperationDecidedBy = (typeof OperationDecidedBy)[keyof typeof OperationDecidedBy];
export const OPERATION_DECIDERS = Object.freeze(Object.values(OperationDecidedBy)) as readonly OperationDecidedBy[];

export const OperationAttemptStatus = {
  Ok: "ok",
  Failed: "failed",
  LowConfidence: "low_confidence",
  Shadow: "shadow",
  StaleCalibration: "stale_calibration",
} as const;
export type OperationAttemptStatus = (typeof OperationAttemptStatus)[keyof typeof OperationAttemptStatus];
export const OPERATION_ATTEMPT_STATUSES = Object.freeze(Object.values(OperationAttemptStatus)) as readonly OperationAttemptStatus[];

export const OperationEventKind = {
  Started: "operation.started",
  Completed: "operation.completed",
  Failed: "operation.failed",
  Skipped: "operation.skipped",
} as const;
export type OperationEventKind = (typeof OperationEventKind)[keyof typeof OperationEventKind];
export const OPERATION_EVENT_KINDS = Object.freeze(Object.values(OperationEventKind)) as readonly OperationEventKind[];

export type OperationTerminalEventKind =
  | typeof OperationEventKind.Completed
  | typeof OperationEventKind.Failed
  | typeof OperationEventKind.Skipped;

export function operationEventKindOf(status: OperationRunStatus): OperationTerminalEventKind {
  switch (status) {
    case OperationRunStatus.Ok:
      return OperationEventKind.Completed;
    case OperationRunStatus.Skipped:
      return OperationEventKind.Skipped;
    case OperationRunStatus.Failed:
    case OperationRunStatus.Escalated:
      return OperationEventKind.Failed;
  }
}

export function operationPurpose(id: OperationId): OperationId {
  return OPERATIONS[id].id;
}

export const TURN_PURPOSE = "turn";

export const API_PURPOSE = "api";

export const RUN_ID_PREFIX = "run_";

export function newRunId(): string {
  return `${RUN_ID_PREFIX}${newId()}`;
}

const count = z.number().int().nonnegative();

export const OperationUsageSchema = z.object({
  prompt_tokens: count.default(0),
  completion_tokens: count.default(0),
  total_tokens: count.default(0),
  prompt_tokens_details: z.object({ cached_tokens: count.optional(), cache_write_tokens: count.optional() }).optional(),
  completion_tokens_details: z.object({ reasoning_tokens: count.optional() }).optional(),
  cost: z.number().nonnegative().optional(),
});
export type OperationUsage = z.infer<typeof OperationUsageSchema>;

export const OperationRunSchema = z.object({
  id: z.string().startsWith(RUN_ID_PREFIX),
  tenant: z.string(),
  sessionId: z.string(),
  timelineId: z.string(),
  turnId: z.string().nullable().default(null),
  aspect: z.string(),
  operation: z.enum(OPERATION_IDS as [OperationId, ...OperationId[]]),
  trigger: z.enum(OPERATION_TRIGGERS as [OperationTrigger, ...OperationTrigger[]]),
  status: z.enum(OPERATION_RUN_STATUSES as [OperationRunStatus, ...OperationRunStatus[]]),
  skipReason: z.enum(OPERATION_SKIP_REASONS as [OperationSkipReason, ...OperationSkipReason[]]).nullable().default(null),
  result: z.unknown().nullable().default(null),
  refs: z.record(z.string(), z.unknown()).default({}),
  supersedesRunId: z.string().nullable().default(null),
  settingsDigest: z.string(),
  inputDigest: z.string(),
  decidedBy: z.enum(OPERATION_DECIDERS as [OperationDecidedBy, ...OperationDecidedBy[]]).default(OperationDecidedBy.Executor),
  startedAt: z.date(),
  finishedAt: z.date().nullable().default(null),
});
export type OperationRun = z.infer<typeof OperationRunSchema>;

export const OperationAttemptSchema = z.object({
  runId: z.string(),
  n: z.number().int().positive(),
  endpoint: z.enum(ENDPOINT_KIND_LIST as [EndpointKind, ...EndpointKind[]]),
  model: z.string(),
  provider: z.string().nullable().default(null),
  status: z.enum(OPERATION_ATTEMPT_STATUSES as [OperationAttemptStatus, ...OperationAttemptStatus[]]),
  confidence: z.number().min(0).max(1).nullable().default(null),
  errorType: z.string().nullable().default(null),
  usage: OperationUsageSchema,
  latencyMs: count.nullable().default(null),
  generationId: z.string().nullable().default(null),
  shadow: z.boolean().default(false),
  features: z.unknown().nullable().default(null),
  calibration: z.string().nullable().default(null),
});
export type OperationAttempt = z.infer<typeof OperationAttemptSchema>;

export const DEFAULT_OPERATION_RETENTION_DAYS = 30;

export const FEATURES_MAX_CHARS = 500;
export const FEATURES_MAX_ITEMS = 20;

export function redactFeatures(value: unknown, redact: (text: string) => string = (text) => text, depth = 4): unknown {
  if (typeof value === "string") {
    const clean = redact(value);
    return clean.length > FEATURES_MAX_CHARS ? clean.slice(0, FEATURES_MAX_CHARS) : clean;
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (depth <= 0) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.slice(0, FEATURES_MAX_ITEMS).map((item) => redactFeatures(item, redact, depth - 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, FEATURES_MAX_ITEMS)) {
      if (item !== undefined) {
        out[key] = redactFeatures(item, redact, depth - 1);
      }
    }
    return out;
  }
  return null;
}
