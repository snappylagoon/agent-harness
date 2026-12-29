
import { z } from "zod";

import { AiAnswerSchema, AiApprovalAskSchema, AiApprovalDurationSchema, AiQuestionAskSchema } from "@agent-harness/core/Authoring";
import type { AiAnswer, AiApprovalDuration } from "@agent-harness/core/Authoring";
import type { AiCallError } from "@agent-harness/core/Authoring";
import { AiMessageSchema, AiTurnSchema } from "@agent-harness/core/Authoring";
import type { AiTurn } from "@agent-harness/core/Authoring";
import type { AiApprovalAsk, AiQuestionAsk } from "@agent-harness/core/Authoring";
import { AiCallErrorSchema } from "@agent-harness/core/Authoring";
import { AiContextMeasurementSchema, AiRuntimeUpdateSchema, AiDeltaSchema } from "@agent-harness/core/Authoring";
import type { AiContextMeasurement, AiDelta } from "@agent-harness/core/Authoring";
import { AiToolCompletedSchema, AiToolFailedSchema } from "../tools/Contract";
import type { AiToolCompleted, AiToolFailed } from "../tools/Contract";
import { AiTurnCauseSchema } from "../records/Cause";
import type { AiTurnCause } from "../records/Cause";
import { AiBudgetDimensionSchema } from "../records/Context";
import type { AiBudgetDimension } from "../records/Context";
import { AiTurnOutcome, aiTurnOutcomeHasNoCause } from "../records/Outcome";

const deadline = z.coerce.date().nullable().default(null);

const answerOnTheWire = z.preprocess((value) => {
  if (typeof value === "object" && value !== null && "at" in value && typeof value.at === "string") {
    return { ...value, at: new Date(value.at) };
  }
  return value;
}, AiAnswerSchema);

export const AiModelStartedSchema = z
  .strictObject({ signal: z.literal("model_started"), messageId: z.string(), address: z.string() })
  .readonly();
export type AiModelStarted = z.infer<typeof AiModelStartedSchema>;

const runtimeSignal = z.strictObject({ signal: z.literal("runtime"), update: AiRuntimeUpdateSchema, sessionId: z.string().nullable() });

export const AiModelDeltaSchema = z
  .strictObject({ signal: z.literal("model_delta"), messageId: z.string(), delta: AiDeltaSchema })
  .readonly();
export type AiModelDelta = z.infer<typeof AiModelDeltaSchema>;

export const AiModelFinishedSchema = z
  .strictObject({
    signal: z.literal("model_finished"),
    generation: AiTurnSchema,
    context: AiContextMeasurementSchema.nullable().default(null),
  })
  .readonly();
export type AiModelFinished = z.infer<typeof AiModelFinishedSchema>;

export const AiModelFailureSchema = z
  .strictObject({ signal: z.literal("model_failure"), error: AiCallErrorSchema })
  .readonly();
export type AiModelFailure = z.infer<typeof AiModelFailureSchema>;

export const AiToolStartedSchema = z
  .strictObject({ signal: z.literal("tool_started"), toolUseId: z.string() })
  .readonly();
export type AiToolStarted = z.infer<typeof AiToolStartedSchema>;

export const AiToolEndedSchema = z
  .strictObject({
    signal: z.literal("tool_ended"),
    toolUseId: z.string(),
    outcome: z.discriminatedUnion("kind", [AiToolCompletedSchema, AiToolFailedSchema]),
  })
  .readonly();
export type AiToolEnded = z.infer<typeof AiToolEndedSchema>;

export const AiApprovalAskedSchema = z
  .strictObject({
    signal: z.literal("approval_asked"),
    ask: AiApprovalAskSchema,
    deadline,
    toolUseId: z.string().nullable().default(null),
  })
  .readonly();
export type AiApprovalAsked = z.infer<typeof AiApprovalAskedSchema>;

export const AiApprovalDecidedSchema = z
  .strictObject({
    signal: z.literal("approval_decided"),
    ask: AiApprovalAskSchema,
    approved: z.boolean(),
    by: z.string(),
    reason: z.string().default(""),
    duration: AiApprovalDurationSchema.nullable().default(null),
    toolUseId: z.string().nullable().default(null),
    automatic: z.boolean().default(false),
  })
  .readonly();
export type AiApprovalDecided = z.infer<typeof AiApprovalDecidedSchema>;

export const AiQuestionAskedSchema = z
  .strictObject({
    signal: z.literal("question_asked"),
    toolUseId: z.string(),
    ask: AiQuestionAskSchema,
    deadline,
  })
  .readonly();
export type AiQuestionAsked = z.infer<typeof AiQuestionAskedSchema>;

export const AiQuestionAnsweredSchema = z
  .strictObject({
    signal: z.literal("question_answered"),
    toolUseId: z.string(),
    ask: AiQuestionAskSchema,
    answer: answerOnTheWire,
  })
  .readonly();
export type AiQuestionAnswered = z.infer<typeof AiQuestionAnsweredSchema>;

export const AiQuestionExpiredSchema = z
  .strictObject({
    signal: z.literal("question_expired"),
    toolUseId: z.string(),
    ask: AiQuestionAskSchema,
    seconds: z.number(),
  })
  .readonly();
export type AiQuestionExpired = z.infer<typeof AiQuestionExpiredSchema>;

export const AiSessionTitledSchema = z
  .strictObject({ signal: z.literal("session_titled"), title: z.string().min(1) })
  .readonly();
export type AiSessionTitled = z.infer<typeof AiSessionTitledSchema>;

export const AiHarnessReportedSchema = z
  .strictObject({
    signal: z.literal("harness_reported"),
    resumeNote: z.string().nullable().default(null),
    sessionId: z.string().nullable().default(null),
    version: z.string().nullable().default(null),
    models: z.array(z.string()).readonly().default([]),
    route: z.string().nullable().default(null),
    turns: z.number().int().nullable().default(null),
    costUsd: z.number().nullable().default(null),
  })
  .readonly();
export type AiHarnessReported = z.infer<typeof AiHarnessReportedSchema>;

export const AiHarnessOutcomeSchema = z.enum([
  AiTurnOutcome.Completed,
  AiTurnOutcome.Exhausted,
  AiTurnOutcome.Failed,
  AiTurnOutcome.Canceled,
]);
export type AiHarnessOutcome = z.infer<typeof AiHarnessOutcomeSchema>;

export const AiHarnessEndSchema = z
  .strictObject({
    signal: z.literal("harness_end"),
    status: AiHarnessOutcomeSchema,
    error: AiCallErrorSchema.nullable().default(null),
    reason: z.string().nullable().default(null),
    exhaustedBy: AiBudgetDimensionSchema.nullable().default(null),
    cause: AiTurnCauseSchema.nullable().default(null),
  })
  .refine((end) => end.exhaustedBy === null || end.status === AiTurnOutcome.Exhausted, {
    message: "exhausted_by is set only when the end is exhausted",
  })
  .refine((end) => end.error === null || end.status === AiTurnOutcome.Failed, {
    message: "an error is carried only by a failed end",
  })
  .refine((end) => end.cause === null || !aiTurnOutcomeHasNoCause(end.status), {
    message: "a completed end carries no cause",
  })
  .readonly();
export type AiHarnessEnd = z.infer<typeof AiHarnessEndSchema>;

/** The history replayed to the harness was compacted first: the turn appends these messages. */
export const AiHistoryCompactedSchema = z.object({
  signal: z.literal("history_compacted"),
  messages: z.array(AiMessageSchema),
});
export type AiHistoryCompacted = z.infer<typeof AiHistoryCompactedSchema>;

export type AiHarnessSignal =
  | AiHistoryCompacted
  | AiModelStarted
  | z.infer<typeof runtimeSignal>
  | AiModelDelta
  | AiModelFinished
  | AiModelFailure
  | AiApprovalAsked
  | AiApprovalDecided
  | AiQuestionAsked
  | AiQuestionAnswered
  | AiQuestionExpired
  | AiToolStarted
  | AiToolEnded
  | AiSessionTitled
  | AiHarnessReported
  | AiHarnessEnd;

export const AiHarnessSignalSchema = z.discriminatedUnion("signal", [
  AiHistoryCompactedSchema,
  AiModelStartedSchema,
  runtimeSignal,
  AiModelDeltaSchema,
  AiModelFinishedSchema,
  AiModelFailureSchema,
  AiApprovalAskedSchema,
  AiApprovalDecidedSchema,
  AiQuestionAskedSchema,
  AiQuestionAnsweredSchema,
  AiQuestionExpiredSchema,
  AiToolStartedSchema,
  AiToolEndedSchema,
  AiSessionTitledSchema,
  AiHarnessReportedSchema,
  AiHarnessEndSchema,
]);


export function aiModelStarted(messageId: string, address: string): AiModelStarted {
  return { signal: "model_started", messageId, address };
}

export function aiModelDelta(messageId: string, delta: AiDelta): AiModelDelta {
  return { signal: "model_delta", messageId, delta };
}

export function aiModelFinished(generation: AiTurn, context: AiContextMeasurement | null = null): AiModelFinished {
  return { signal: "model_finished", generation, context };
}

export function aiModelFailure(error: AiCallError): AiModelFailure {
  return { signal: "model_failure", error };
}

export function aiToolStarted(toolUseId: string): AiToolStarted {
  return { signal: "tool_started", toolUseId };
}

export function aiToolEnded(toolUseId: string, outcome: AiToolCompleted | AiToolFailed): AiToolEnded {
  return { signal: "tool_ended", toolUseId, outcome };
}

export function aiSessionTitled(title: string): AiSessionTitled {
  return { signal: "session_titled", title };
}

export function aiApprovalAsked(
  ask: AiApprovalAsk,
  options: { deadline?: Date | null; toolUseId?: string | null } = {},
): AiApprovalAsked {
  return { signal: "approval_asked", ask, deadline: options.deadline ?? null, toolUseId: options.toolUseId ?? null };
}

export function aiApprovalDecided(
  ask: AiApprovalAsk,
  approved: boolean,
  by: string,
  options: {
    reason?: string;
    duration?: AiApprovalDuration | null;
    toolUseId?: string | null;
    automatic?: boolean;
  } = {},
): AiApprovalDecided {
  return {
    signal: "approval_decided",
    ask,
    approved,
    by,
    reason: options.reason ?? "",
    duration: options.duration ?? null,
    toolUseId: options.toolUseId ?? null,
    automatic: options.automatic ?? false,
  };
}

export function aiQuestionAsked(
  toolUseId: string,
  ask: AiQuestionAsk,
  deadlineAt: Date | null = null,
): AiQuestionAsked {
  return { signal: "question_asked", toolUseId, ask, deadline: deadlineAt };
}

export function aiQuestionAnswered(toolUseId: string, ask: AiQuestionAsk, answer: AiAnswer): AiQuestionAnswered {
  return { signal: "question_answered", toolUseId, ask, answer };
}

export function aiQuestionExpired(toolUseId: string, ask: AiQuestionAsk, seconds: number): AiQuestionExpired {
  return { signal: "question_expired", toolUseId, ask, seconds };
}

export function aiHarnessReported(
  fields: {
    sessionId?: string | null;
    resumeNote?: string | null;
    version?: string | null;
    models?: readonly string[];
    route?: string | null;
    turns?: number | null;
    costUsd?: number | null;
  } = {},
): AiHarnessReported {
  return {
    signal: "harness_reported",
    resumeNote: fields.resumeNote ?? null,
    sessionId: fields.sessionId ?? null,
    version: fields.version ?? null,
    models: fields.models ?? [],
    route: fields.route ?? null,
    turns: fields.turns ?? null,
    costUsd: fields.costUsd ?? null,
  };
}

export function aiHarnessEnd(status: typeof AiTurnOutcome.Completed): AiHarnessEnd;
export function aiHarnessEnd(
  status: typeof AiTurnOutcome.Failed,
  fields?: { error?: AiCallError | null; reason?: string | null; cause?: AiTurnCause | null },
): AiHarnessEnd;
export function aiHarnessEnd(
  status: typeof AiTurnOutcome.Canceled,
  fields?: { reason?: string | null; cause?: AiTurnCause | null },
): AiHarnessEnd;
export function aiHarnessEnd(
  status: typeof AiTurnOutcome.Exhausted,
  fields?: { exhaustedBy?: AiBudgetDimension | null; reason?: string | null; cause?: AiTurnCause | null },
): AiHarnessEnd;
export function aiHarnessEnd(
  status: AiHarnessOutcome,
  fields: {
    error?: AiCallError | null;
    reason?: string | null;
    exhaustedBy?: AiBudgetDimension | null;
    cause?: AiTurnCause | null;
  } = {},
): AiHarnessEnd {
  return {
    signal: "harness_end",
    status,
    error: fields.error ?? null,
    reason: fields.reason ?? null,
    exhaustedBy: fields.exhaustedBy ?? null,
    cause: fields.cause ?? null,
  };
}
