import { z } from "zod";

import { assertNever } from "@agent-harness/protocol/Never";

import { JsonValueSchema } from "@agent-harness/core/Authoring";
import type { JsonValue } from "@agent-harness/core/Authoring";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AiCallErrorKind } from "@agent-harness/core/Authoring";
import type { AiCallError } from "@agent-harness/core/Authoring";
import { AiStopReason } from "@agent-harness/core/Authoring";
import { AiRole } from "@agent-harness/core/Authoring";
import { AiBudgetDimension, aiTurnSpendBudgetedTokens } from "./Context";
import type { AiAgentContext } from "./Context";
import { AiGeneratedExtension, latest } from "./Messages";
import { AiTurnOutcome } from "./Outcome";


export const AiCauseCategory = {
  Budget: "budget",
  Model: "model",
  Approval: "approval",
  Ask: "ask",
  Tools: "tools",
  Runtime: "runtime",
  Cancel: "cancel",
  Request: "request",
  Internal: "internal",
} as const;
export type AiCauseCategory = (typeof AiCauseCategory)[keyof typeof AiCauseCategory];

export const AiCauseCode = {
  BudgetSteps: "budget_steps",
  BudgetTokens: "budget_tokens",
  BudgetCost: "budget_cost",
  BudgetSeconds: "budget_seconds",
  OutputTruncated: "output_truncated",
  ContextWindowExceeded: "context_window_exceeded",
  ContentFilter: "content_filter",
  ModelRefusedRequest: "model_refused_request",
  ModelThrottled: "model_throttled",
  ModelUnavailable: "model_unavailable",
  ModelStreamIncomplete: "model_stream_incomplete",
  ApprovalTimeout: "approval_timeout",
  ApprovalDeclined: "approval_declined",
  ApproverFailed: "approver_failed",
  DeniedByRule: "denied_by_rule",
  QuestionExpired: "question_expired",
  AskFailed: "ask_failed",
  ToolsUnavailable: "tools_unavailable",
  RuntimeUnavailable: "runtime_unavailable",
  RuntimeRejected: "runtime_rejected",
  PlacementRefused: "placement_refused",
  NoRuntime: "no_runtime",
  TurnLost: "turn_lost",
  WorkerLost: "worker_lost",
  ConnectionLost: "connection_lost",
  DatabaseBusy: AiErrorCode.DatabaseBusy,
  CanceledByUser: "canceled_by_user",
  CanceledBySession: "canceled_by_session",
  CanceledBySystem: "canceled_by_system",
  InvalidRequest: "invalid_request",
  InvalidContext: "invalid_context",
  HarnessUnsupported: "harness_unsupported",
  InternalError: "internal_error",
  RoutingFailed: "routing_failed",
} as const;
export type AiCauseCode = (typeof AiCauseCode)[keyof typeof AiCauseCode];

const C = AiCauseCode;
const K = AiCauseCategory;

export const CATEGORY: Readonly<Record<AiCauseCode, AiCauseCategory>> = {
  [C.BudgetSteps]: K.Budget,
  [C.BudgetTokens]: K.Budget,
  [C.BudgetCost]: K.Budget,
  [C.BudgetSeconds]: K.Budget,
  [C.OutputTruncated]: K.Model,
  [C.ContextWindowExceeded]: K.Model,
  [C.ContentFilter]: K.Model,
  [C.ModelRefusedRequest]: K.Model,
  [C.ModelThrottled]: K.Model,
  [C.ModelUnavailable]: K.Model,
  [C.ModelStreamIncomplete]: K.Model,
  [C.ApprovalTimeout]: K.Approval,
  [C.ApprovalDeclined]: K.Approval,
  [C.ApproverFailed]: K.Approval,
  [C.DeniedByRule]: K.Approval,
  [C.QuestionExpired]: K.Ask,
  [C.AskFailed]: K.Ask,
  [C.ToolsUnavailable]: K.Tools,
  [C.RuntimeUnavailable]: K.Runtime,
  [C.RuntimeRejected]: K.Runtime,
  [C.PlacementRefused]: K.Runtime,
  [C.NoRuntime]: K.Runtime,
  [C.TurnLost]: K.Runtime,
  [C.WorkerLost]: K.Runtime,
  [C.ConnectionLost]: K.Runtime,
  [C.DatabaseBusy]: K.Runtime,
  [C.CanceledByUser]: K.Cancel,
  [C.CanceledBySession]: K.Cancel,
  [C.CanceledBySystem]: K.Cancel,
  [C.InvalidRequest]: K.Request,
  [C.InvalidContext]: K.Request,
  [C.HarnessUnsupported]: K.Request,
  [C.InternalError]: K.Internal,
  [C.RoutingFailed]: K.Internal,
};

export const RETRYABLE: ReadonlySet<string> = new Set<AiCauseCode>([
  C.ModelThrottled,
  C.ModelUnavailable,
  C.ModelStreamIncomplete,
  C.ApprovalTimeout,
  C.ApproverFailed,
  C.QuestionExpired,
  C.AskFailed,
  C.ToolsUnavailable,
  C.RuntimeUnavailable,
  C.RuntimeRejected,
  C.PlacementRefused,
  C.TurnLost,
  C.WorkerLost,
  C.ConnectionLost,
  C.DatabaseBusy,
  C.CanceledByUser,
  C.CanceledBySession,
  C.CanceledBySystem,
]);

export const MESSAGE: Readonly<Record<AiCauseCode, string>> = {
  [C.BudgetSteps]: "The turn used all its steps before it finished: raise max_steps, or ask for less at once.",
  [C.BudgetTokens]: "The turn used all its tokens before it finished: raise max_total_tokens, or ask for less.",
  [C.BudgetCost]: "The turn reached its cost limit before it finished: raise max_cost_usd, or ask for less.",
  [C.BudgetSeconds]: "The turn ran out of time: raise max_seconds, or ask for less at once.",
  [C.OutputTruncated]: "The model's answer was cut off by its output limit: raise max_output_tokens.",
  [C.ContextWindowExceeded]: "The conversation filled the model's context window: start a new one, or send less.",
  [C.ContentFilter]: "The model provider withheld the answer: rephrase the request.",
  [C.ModelRefusedRequest]: "The model provider refused the request: check the model and its settings.",
  [C.ModelThrottled]: "The model provider is throttling requests: try again in a moment.",
  [C.ModelUnavailable]: "The model could not be reached: try again in a moment.",
  [C.ModelStreamIncomplete]: "The model's answer stopped before it ended: try again.",
  [C.ApprovalTimeout]: "Nobody answered a tool approval in time: try again and answer it, or lengthen the wait.",
  [C.ApprovalDeclined]: "A person declined a tool call, which ended the turn.",
  [C.ApproverFailed]: "The approval could not be asked for: try again.",
  [C.DeniedByRule]: "A permission rule denied a tool call, which ended the turn.",
  [C.QuestionExpired]: "Nobody answered the assistant's question in time: try again and answer it.",
  [C.AskFailed]: "The question could not be asked: try again.",
  [C.ToolsUnavailable]: "A tool server this session needs is unavailable: try again later.",
  [C.RuntimeUnavailable]: "The runtime that runs this session could not be reached: try again.",
  [C.RuntimeRejected]: "The runtime did not take the turn: try again.",
  [C.PlacementRefused]: "No runtime could be started for the turn: try again in a moment.",
  [C.NoRuntime]: "The session type names a runtime this deployment does not have: fix its configuration.",
  [C.TurnLost]: "The runtime lost the turn and it cannot be carried on: ask again.",
  [C.WorkerLost]: "The process running the turn stopped: ask again.",
  [C.ConnectionLost]: "The service lost its database connection while it held the turn: ask again.",
  [C.DatabaseBusy]: "The database was busy and the turn could not be kept: ask again.",
  [C.CanceledByUser]: "The turn was canceled.",
  [C.CanceledBySession]: "The turn was canceled with its session.",
  [C.CanceledBySystem]: "The system stopped the turn.",
  [C.InvalidRequest]: "The request was refused as invalid: fix it and ask again.",
  [C.InvalidContext]: "The conversation cannot be continued as it is stored.",
  [C.HarnessUnsupported]: "This session's harness cannot run this turn here.",
  [C.InternalError]: "Something went wrong inside the platform: report it if it happens again.",
  [C.RoutingFailed]: "This session's graph could not decide where to go next: check its rules.",
};

export const VOCABULARY: ReadonlySet<string> = new Set(Object.values(AiCauseCode));

export const AiTurnCauseSchema = z
  .strictObject({
    category: z.string().min(1),
    code: z.string().min(1),
    message: z.string(),
    retryable: z.boolean(),
    source: z.string().min(1),
    detail: z.record(z.string(), JsonValueSchema).default(() => ({})),
  })
  .readonly();
export type AiTurnCause = z.infer<typeof AiTurnCauseSchema>;

function isKnown(code: string): code is AiCauseCode {
  return VOCABULARY.has(code);
}

export function categoryOf(code: string): AiCauseCategory {
  return isKnown(code) ? CATEGORY[code] : AiCauseCategory.Internal;
}

export function turnCause(
  code: AiCauseCode | string,
  message: string | null | undefined,
  options: {
    readonly source: string;
    readonly detail?: Readonly<Record<string, unknown>> | null;
    readonly retryable?: boolean | null;
  },
): AiTurnCause {
  const known = isKnown(code) ? code : null;
  const detail: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(options.detail ?? {})) {
    if (value !== null && value !== undefined) {
      detail[key] = toJson(value);
    }
  }
  return AiTurnCauseSchema.parse({
    category: categoryOf(code),
    code,
    message: message || (known !== null ? MESSAGE[known] : code),
    retryable: options.retryable ?? (known !== null && RETRYABLE.has(known)),
    source: options.source,
    detail,
  });
}

export function safeCause(build: () => AiTurnCause | null, options: { readonly where: string }): AiTurnCause | null {
  try {
    return build();
  } catch (error) {
    console.warn(`turn cause: building it at ${options.where} threw; the turn is labelled internal_error`, error);
    return missingCause(options.where, { exception: error instanceof Error ? error.constructor.name : typeof error });
  }
}

export function missingCause(where: string, options: { readonly exception?: string | null } = {}): AiTurnCause {
  const detail: Record<string, JsonValue> = { missing_cause: where };
  if (options.exception !== undefined && options.exception !== null) {
    detail.exception = options.exception;
  }
  return Object.freeze({
    category: AiCauseCategory.Internal,
    code: AiCauseCode.InternalError,
    message: MESSAGE[AiCauseCode.InternalError],
    retryable: false,
    source: where,
    detail: Object.freeze(detail),
  });
}

export function exceptionCause(error: unknown, options: { readonly where: string; readonly message?: string | null }): AiTurnCause {
  const text = error instanceof Error ? error.message : String(error);
  return turnCause(AiCauseCode.InternalError, options.message, {
    source: options.where,
    detail: {
      exception: error instanceof Error ? error.constructor.name : typeof error,
      where: options.where,
      error: text.slice(0, 500) || null,
    },
  });
}


const FROM_CODE: Readonly<Record<string, AiCauseCode>> = {
  failed: C.InternalError,
  harness_ended_silently: C.InternalError,
  harness_cannot_suspend: C.HarnessUnsupported,
  approval_denied: C.ApprovalDeclined,
  budget_spent: C.BudgetTokens,
  nothing_to_read: C.InvalidContext,
  tool_not_enabled: C.InvalidRequest,
  permissions_not_allowed: C.InvalidRequest,
  transcript_not_this_turn: C.InvalidContext,
  turn_message_without_id: C.InvalidContext,
  waiting_call_not_open: C.InvalidContext,
  redirect_not_a_user_message: C.InvalidRequest,
  resolution_not_outstanding: C.InvalidRequest,
  answer_without_giver: C.InvalidRequest,
  invalid_answer: C.InvalidRequest,
  conflicting_resolutions: C.InvalidRequest,
  routing_not_allowed: C.InvalidRequest,
  auto_approve_not_allowed: C.InvalidRequest,
  suspend_not_allowed: C.InvalidRequest,
  resume_not_enabled: C.InvalidRequest,
  previous_and_context: C.InvalidRequest,
  caller_mismatch: C.InvalidRequest,
  conversation_id_mismatch: C.InvalidRequest,
  foreign_previous: C.InvalidContext,
  previous_without_context: C.InvalidContext,
  previous_has_open_calls: C.InvalidContext,
  context_has_open_calls: C.InvalidContext,
  unknown_model: C.InvalidRequest,
  no_model: C.InvalidRequest,
  catalogue_unavailable: C.ModelUnavailable,
  binding_unavailable: C.ModelUnavailable,
  cli_not_found: C.HarnessUnsupported,
  cli_approval_unavailable: C.HarnessUnsupported,
  cli_version_unsupported: C.HarnessUnsupported,
  cli_skill_invalid: C.InvalidRequest,
  cli_route_unresolvable: C.HarnessUnsupported,
  cli_route_unsupported: C.HarnessUnsupported,
  cli_model_unsupported: C.HarnessUnsupported,
  cli_model_endpoint_unavailable: C.InternalError,
  cli_budget: C.BudgetCost,
  cli_max_turns: C.BudgetSteps,
  cli_api_error: C.ModelUnavailable,
  cli_no_result: C.InternalError,
  cli_exit_code: C.InternalError,
  stream_incomplete: C.ModelStreamIncomplete,
  incomplete_stream: C.ModelStreamIncomplete,
  context_overflow: C.ContextWindowExceeded,
  unreachable: C.ModelUnavailable,
  timeout: C.ModelUnavailable,
  missing_usage: C.ModelUnavailable,
  malformed_response: C.ModelUnavailable,
  inconsistent_response: C.ModelUnavailable,
  unsupported_setting: C.InvalidRequest,
  unsupported_value: C.InvalidRequest,
  unsupported_kind: C.InvalidRequest,
  unsupported_content: C.InvalidRequest,
  unsupported_source: C.InvalidRequest,
  unsent_message: C.InvalidRequest,
  ThrottlingException: C.ModelThrottled,
  TooManyRequestsException: C.ModelThrottled,
  ServiceQuotaExceededException: C.ModelThrottled,
  ValidationException: C.ModelRefusedRequest,
  AccessDeniedException: C.ModelRefusedRequest,
  ResourceNotFoundException: C.ModelRefusedRequest,
  ModelNotReadyException: C.ModelUnavailable,
  ModelTimeoutException: C.ModelUnavailable,
  ModelErrorException: C.ModelUnavailable,
  ServiceUnavailableException: C.ModelUnavailable,
  InternalServerException: C.ModelUnavailable,
  ModelStreamErrorException: C.ModelStreamIncomplete,
};

const BY_KIND: Readonly<Partial<Record<AiCallErrorKind, AiCauseCode>>> = {
  [AiCallErrorKind.Throttle]: C.ModelThrottled,
  [AiCallErrorKind.Transport]: C.ModelUnavailable,
  [AiCallErrorKind.ContentFilter]: C.ContentFilter,
  [AiCallErrorKind.Canceled]: C.CanceledBySystem,
};

const FROM_CODE_LOOP: ReadonlySet<string> = new Set([
  "stream_incomplete",
  "incomplete_stream",
  "context_overflow",
  "unreachable",
  "timeout",
  "missing_usage",
  "malformed_response",
  "inconsistent_response",
  "cli_api_error",
  "catalogue_unavailable",
  "binding_unavailable",
]);

export function codeOfError(error: AiCallError): AiCauseCode {
  const raw = error.code;
  if (isKnown(raw)) {
    return raw;
  }
  const mapped = Object.hasOwn(FROM_CODE, raw) ? FROM_CODE[raw] : undefined;
  if (mapped !== undefined) {
    return mapped;
  }
  if (raw.startsWith("cli_")) {
    return C.InternalError;
  }
  if (error.kind === AiCallErrorKind.Request) {
    return raw.endsWith("Exception") ? C.ModelRefusedRequest : C.InternalError;
  }
  return BY_KIND[error.kind] ?? C.InternalError;
}

export function causeOfError(error: AiCallError, options: { readonly source: string }): AiTurnCause {
  const code = codeOfError(error);
  const detail: Record<string, unknown> = { error_kind: error.kind };
  if (error.code !== code) {
    const key = CATEGORY[code] === K.Model && !FROM_CODE_LOOP.has(error.code) ? "provider_code" : "error_code";
    detail[key] = error.code;
  }
  const retryable = CATEGORY[code] === K.Model ? error.retryable : null;
  return turnCause(code, error.message || null, { source: options.source, detail, retryable });
}


const BUDGET_CODE: Readonly<Record<AiBudgetDimension, AiCauseCode>> = {
  [AiBudgetDimension.Steps]: C.BudgetSteps,
  [AiBudgetDimension.Tokens]: C.BudgetTokens,
  [AiBudgetDimension.Cost]: C.BudgetCost,
  [AiBudgetDimension.Seconds]: C.BudgetSeconds,
};

export function budgetCause(
  dimension: AiBudgetDimension,
  options: {
    readonly source: string;
    readonly context?: AiAgentContext | null;
    readonly reason?: string | null;
    readonly now?: Date | null;
  },
): AiTurnCause {
  const { source, context = null, reason = null, now = null } = options;
  let detail: Record<string, unknown> = { dimension };
  let message: string | null = null;
  if (context !== null) {
    const budget = context.budget;
    const spend = context.turn.spend;
    if (dimension === AiBudgetDimension.Steps) {
      detail = { ...detail, budget: budget.maxSteps, spent: spend.steps };
      message = `Out of steps: ${spend.steps} of ${budget.maxSteps} used. Raise max_steps, or ask for less at once.`;
    } else if (dimension === AiBudgetDimension.Tokens) {
      const spent = aiTurnSpendBudgetedTokens(spend, budget);
      const counted = budget.countCachedTokens ? "input, output and cache" : "input and output; cache not counted";
      detail = { ...detail, budget: budget.maxTotalTokens, spent };
      message =
        `Out of tokens: ${grouped(spent)} of ${budget.maxTotalTokens === null ? "None" : grouped(budget.maxTotalTokens)} ` +
        `used (${counted}). Raise max_total_tokens, or ask for less.`;
    } else if (dimension === AiBudgetDimension.Cost) {
      detail = { ...detail, budget: budget.maxCostUsd, spent: spend.costUsd };
      message = `Out of budget: $${Number(spend.costUsd ?? 0).toFixed(2)} of $${(budget.maxCostUsd ?? 0).toFixed(2)} spent. Raise max_cost_usd.`;
    } else {
      let elapsed = spend.elapsedMs / 1000;
      if (now !== null) {
        elapsed = Math.max(elapsed, (now.getTime() - context.turn.startedAt.getTime()) / 1000 - spend.heldMs / 1000);
      }
      const limit = budget.maxSeconds ?? 0;
      detail = { ...detail, budget: budget.maxSeconds, spent: Math.round(elapsed * 10) / 10 };
      message = `Out of time: ${elapsed.toFixed(0)}s of ${limit.toFixed(0)}s used. Raise max_seconds, or ask for less at once.`;
    }
    if (dimension !== AiBudgetDimension.Seconds) {
      const generated = latest(context.turn.messages, AiGeneratedExtension);
      const answer = [...context.turn.messages].reverse().find((m) => m.role === AiRole.ASSISTANT);
      if (
        generated !== null &&
        generated.stopReason === AiStopReason.MaxTokens &&
        answer !== undefined &&
        !answer.content.some((part) => part.kind === "tool_use")
      ) {
        const cap = context.settings.maxOutputTokens ?? null;
        detail = { ...detail, stop_reason: generated.stopReason, max_output_tokens: cap };
        return turnCause(
          C.OutputTruncated,
          `The model's answer was cut off by its output limit (${cap ?? "the default"} tokens) on every pass until the ` +
            `turn's ${dimension} ran out: raise max_output_tokens.`,
          { source, detail },
        );
      }
    }
  } else if (reason) {
    detail = { ...detail, reason };
  }
  return turnCause(BUDGET_CODE[dimension], message, { source, detail });
}

export function causeOfEnd(
  status: AiTurnOutcome,
  options: {
    readonly source: string;
    readonly exhaustedBy?: AiBudgetDimension | null;
    readonly error?: AiCallError | null;
    readonly reason?: string | null;
    readonly context?: AiAgentContext | null;
    readonly now?: Date | null;
  },
): AiTurnCause | null {
  const { source, exhaustedBy = null, error = null, reason = null, context = null, now = null } = options;
  switch (status) {
    case AiTurnOutcome.Completed:
    case AiTurnOutcome.Suspended:
      return null;
    case AiTurnOutcome.Exhausted:
      return budgetCause(exhaustedBy ?? AiBudgetDimension.Steps, { source, context, reason, now });
    case AiTurnOutcome.Canceled: {
      const said = reason && reason !== "canceled" ? `The turn was canceled: ${reason}` : null;
      return turnCause(C.CanceledByUser, said, { source, detail: { reason } });
    }
    case AiTurnOutcome.Failed:
      return error !== null ? causeOfError(error, { source }) : turnCause(C.InternalError, reason, { source, detail: { reason } });
    default:
      return assertNever(status, "turn outcome");
  }
}

export function safeCauseOfEnd(
  status: AiTurnOutcome,
  options: Parameters<typeof causeOfEnd>[1],
): AiTurnCause | null {
  return safeCause(() => causeOfEnd(status, options), { where: options.source });
}

function grouped(value: number): string {
  return value.toLocaleString("en-US");
}

function toJson(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Map) {
    return Object.fromEntries([...value].map(([k, v]) => [String(k), toJson(v)]));
  }
  if (Array.isArray(value) || value instanceof Set) {
    return [...value].map(toJson);
  }
  if (typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJson(v)]));
  }
  return String(value);
}
