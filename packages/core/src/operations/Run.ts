import { z } from "zod";

import { newId } from "../Ids";

import { ENDPOINT_KIND_LIST, OPERATION_IDS, OPERATIONS } from "./Names";
import type { EndpointKind, OperationId } from "./Names";

/**
 * The run record: one `OperationRun` per run of an operation (or per action of a person on what an operation makes), one
 * `OperationAttempt` per executor the run tried. The shape is the plan's ("The run record"); the usage object is OpenRouter's.
 * Operation ids, their purposes and the event kinds are named here and in `Names.ts` only: any other file imports them.
 */

/** Why a run was started. */
export const OperationTrigger = {
  /** Inside a turn, before the model answers. */
  Turn: "turn",
  /** After the turn, off its path. */
  Afterwards: "afterwards",
  /** Beside the turn, in the same step. */
  Alongside: "alongside",
  /** A person asked for it. */
  Manual: "manual",
  /** A queue or a schedule. */
  Background: "background",
  /** The model called a tool that runs it. */
  ToolCall: "tool_call",
} as const;
export type OperationTrigger = (typeof OperationTrigger)[keyof typeof OperationTrigger];
export const OPERATION_TRIGGERS = Object.freeze(Object.values(OperationTrigger)) as readonly OperationTrigger[];

/** How a run ended. */
export const OperationRunStatus = {
  Ok: "ok",
  Failed: "failed",
  Skipped: "skipped",
  /** The call failed or abstained and the decision went to the person (the permission check). */
  Escalated: "escalated",
} as const;
export type OperationRunStatus = (typeof OperationRunStatus)[keyof typeof OperationRunStatus];
export const OPERATION_RUN_STATUSES = Object.freeze(Object.values(OperationRunStatus)) as readonly OperationRunStatus[];

/** Why a run did not call a model. */
export const OperationSkipReason = {
  /** The operation or its aspect is switched off. */
  Disabled: "disabled",
  /** The session's side-call budget is spent. */
  BudgetSpent: "budget_spent",
  /** Nothing to do: the conversation is under the threshold, the title is set, the turn is short. */
  NotNeeded: "not_needed",
  /** The input is empty. */
  NoInput: "no_input",
  /** No executor of the chain can run on an implemented endpoint. */
  NoExecutor: "no_executor",
  /** The turn ended before the run started, or it was stopped. */
  Canceled: "canceled",
} as const;
export type OperationSkipReason = (typeof OperationSkipReason)[keyof typeof OperationSkipReason];
export const OPERATION_SKIP_REASONS = Object.freeze(Object.values(OperationSkipReason)) as readonly OperationSkipReason[];

/** Who made the decision the run records. */
export const OperationDecidedBy = {
  Executor: "executor",
  Person: "person",
} as const;
export type OperationDecidedBy = (typeof OperationDecidedBy)[keyof typeof OperationDecidedBy];
export const OPERATION_DECIDERS = Object.freeze(Object.values(OperationDecidedBy)) as readonly OperationDecidedBy[];

/** How one executor's attempt ended. */
export const OperationAttemptStatus = {
  Ok: "ok",
  Failed: "failed",
  /** Its confidence was below the entry's `min_confidence`: the next executor decides. */
  LowConfidence: "low_confidence",
  /** It ran in shadow mode: recorded, never decided. */
  Shadow: "shadow",
  /** Its confidence was read under a calibration that is out of date: it never decides, the next executor does. */
  StaleCalibration: "stale_calibration",
} as const;
export type OperationAttemptStatus = (typeof OperationAttemptStatus)[keyof typeof OperationAttemptStatus];
export const OPERATION_ATTEMPT_STATUSES = Object.freeze(Object.values(OperationAttemptStatus)) as readonly OperationAttemptStatus[];

/** The event kinds a run emits (one event, carrying the run). */
export const OperationEventKind = {
  Completed: "operation.completed",
  Failed: "operation.failed",
  Skipped: "operation.skipped",
} as const;
export type OperationEventKind = (typeof OperationEventKind)[keyof typeof OperationEventKind];
export const OPERATION_EVENT_KINDS = Object.freeze(Object.values(OperationEventKind)) as readonly OperationEventKind[];

/** The event kind that reports a run with this status. */
export function operationEventKindOf(status: OperationRunStatus): OperationEventKind {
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

/** The purpose a call of the operation carries in the usage ledger: the operation's id. */
export function operationPurpose(id: OperationId): OperationId {
  return OPERATIONS[id].id;
}

/** The purpose of the turn's own model calls in the usage ledger. */
export const TURN_PURPOSE = "turn";

/** The purpose of a call made through the model API (`/api/v1`): the ledger row names the token as its attribution. */
export const API_PURPOSE = "api";

/** The prefix of a run's id. */
export const RUN_ID_PREFIX = "run_";

/** A fresh run id: `run_` and a UUID. */
export function newRunId(): string {
  return `${RUN_ID_PREFIX}${newId()}`;
}

const count = z.number().int().nonnegative();

/** What a call used, in OpenRouter's usage object. */
export const OperationUsageSchema = z.object({
  prompt_tokens: count.default(0),
  completion_tokens: count.default(0),
  total_tokens: count.default(0),
  prompt_tokens_details: z.object({ cached_tokens: count.optional(), cache_write_tokens: count.optional() }).optional(),
  completion_tokens_details: z.object({ reasoning_tokens: count.optional() }).optional(),
  /** The cost in USD; absent while the model is unpriced. */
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
  /** The typed result of the operation. */
  result: z.unknown().nullable().default(null),
  /** The ids the run created or changed: memory ids, a summary revision, a tool call id. */
  refs: z.record(z.string(), z.unknown()).default({}),
  supersedesRunId: z.string().nullable().default(null),
  /** A digest of the executor chain and the prompt (id and version) in force. */
  settingsDigest: z.string(),
  inputDigest: z.string(),
  decidedBy: z.enum(OPERATION_DECIDERS as [OperationDecidedBy, ...OperationDecidedBy[]]).default(OperationDecidedBy.Executor),
  startedAt: z.date(),
  finishedAt: z.date().nullable().default(null),
});
export type OperationRun = z.infer<typeof OperationRunSchema>;

export const OperationAttemptSchema = z.object({
  runId: z.string(),
  /** Its place in the run's chain, from 1. */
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
  /** It ran in shadow mode: it never decided. */
  shadow: z.boolean().default(false),
  /**
   * The redacted input features kept for replay (a decision: the question kind, labels, a bounded text; rerank: the query and
   * candidate names), bounded by `redactFeatures`. `answer` holds the executor's answer, for agreement. Null when not kept.
   */
  features: z.unknown().nullable().default(null),
  /** The calibration id or version the executor's confidence was read under; null for none. */
  calibration: z.string().nullable().default(null),
});
export type OperationAttempt = z.infer<typeof OperationAttemptSchema>;

/** Days an attempt keeps its `features` unless `operationRetention` says otherwise. */
export const DEFAULT_OPERATION_RETENTION_DAYS = 30;

/** The most characters of one string kept in an attempt's `features`. */
export const FEATURES_MAX_CHARS = 500;
/** The most entries of one list or object kept in an attempt's `features`. */
export const FEATURES_MAX_ITEMS = 20;

/**
 * Bound a value for the `features` of an attempt: strings cut at `FEATURES_MAX_CHARS` after `redact` has run over them (the caller's
 * secret and file-body scrubber), lists and objects cut at `FEATURES_MAX_ITEMS`, depth limited. Pure.
 */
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
