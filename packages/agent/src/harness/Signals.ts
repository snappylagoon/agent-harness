/**
 * What a harness reports: a small closed set of facts, in our words, each saying only what the harness knows.
 *
 * A harness never emits an event. It yields these, and `drive` turns them into events, messages and spend, so no
 * harness can break the order of a turn's events or skip the commit rule.
 *
 * Each signal is a value tagged with `signal` (the name the replay wire uses), has a `<Type>Schema`, and is made with a
 * function of the class's name in camelCase (`aiModelStarted(...)`): the Python classes were dataclasses, and a
 * constructor fills what was left out the way their defaults did.
 */

import { z } from "zod";

import { AiAnswerSchema, AiApprovalAskSchema, AiApprovalDurationSchema, AiQuestionAskSchema } from "@agent-harness/core/ask/index";
import { type AiAnswer, type AiApprovalDuration, type AiCallError, AiTurnSchema, type AiTurn } from "@agent-harness/core";
import type { AiApprovalAsk, AiQuestionAsk } from "@agent-harness/core/ask/index";
import { AiCallErrorSchema } from "@agent-harness/core/Errors";
import { AiDeltaSchema } from "@agent-harness/core/generation/index";
import type { AiDelta } from "@agent-harness/core/generation/index";
import { AiToolCompletedSchema, AiToolFailedSchema } from "../tools/Contract";
import type { AiToolCompleted, AiToolFailed } from "../tools/Contract";
import { AiTurnCauseSchema } from "../records/Cause";
import type { AiTurnCause } from "../records/Cause";
import { AiBudgetDimensionSchema } from "../records/Context";
import type { AiBudgetDimension } from "../records/Context";
import { AiTurnOutcome, aiTurnOutcomeHasNoCause } from "../records/Outcome";

const deadline = z.coerce.date().nullable().default(null);

// an answer read back from JSON carries its time as text: the wire form of a Date
const answerOnTheWire = z.preprocess((value) => {
  if (typeof value === "object" && value !== null && "at" in value && typeof value.at === "string") {
    return { ...value, at: new Date(value.at) };
  }
  return value;
}, AiAnswerSchema);

/** A model call began. `messageId` is the id its answer will carry; `address` names the model. */
export const AiModelStartedSchema = z
  .strictObject({ signal: z.literal("model_started"), messageId: z.string(), address: z.string() })
  .readonly();
export type AiModelStarted = z.infer<typeof AiModelStartedSchema>;

/** A piece of the answer of the call `messageId`, for showing it as it arrives. */
export const AiModelDeltaSchema = z
  .strictObject({ signal: z.literal("model_delta"), messageId: z.string(), delta: AiDeltaSchema })
  .readonly();
export type AiModelDelta = z.infer<typeof AiModelDeltaSchema>;

/** The call answered: the message (which may ask for tools), why it stopped, and what it cost. */
export const AiModelFinishedSchema = z
  .strictObject({ signal: z.literal("model_finished"), generation: AiTurnSchema })
  .readonly();
export type AiModelFinished = z.infer<typeof AiModelFinishedSchema>;

/** The call failed. The harness says how the turn ends with `AiHarnessEnd`. */
export const AiModelFailureSchema = z
  .strictObject({ signal: z.literal("model_failure"), error: AiCallErrorSchema })
  .readonly();
export type AiModelFailure = z.infer<typeof AiModelFailureSchema>;

/** The tool call `toolUseId`, asked for by the last answer, is running. */
export const AiToolStartedSchema = z
  .strictObject({ signal: z.literal("tool_started"), toolUseId: z.string() })
  .readonly();
export type AiToolStarted = z.infer<typeof AiToolStartedSchema>;

/** The tool call `toolUseId` ended: with its output, or with the error that ended it. */
export const AiToolEndedSchema = z
  .strictObject({
    signal: z.literal("tool_ended"),
    toolUseId: z.string(),
    outcome: z.discriminatedUnion("kind", [AiToolCompletedSchema, AiToolFailedSchema]),
  })
  .readonly();
export type AiToolEnded = z.infer<typeof AiToolEndedSchema>;

/**
 * A person is being asked `ask`, whatever it is for: `drive` routes on `ask.approves` (a tool call, or a permission).
 * `toolUseId` is the call it is about, when there is one: the call a tool approval is for, or the call that needed a
 * permission. `deadline` is when the wait ends, or `null` when it waits as long as it takes.
 */
export const AiApprovalAskedSchema = z
  .strictObject({
    signal: z.literal("approval_asked"),
    ask: AiApprovalAskSchema,
    deadline,
    toolUseId: z.string().nullable().default(null),
  })
  .readonly();
export type AiApprovalAsked = z.infer<typeof AiApprovalAskedSchema>;

/**
 * The answer to `ask`: a person's yes or no, or `timeout` or `approver` when nobody could say. A tool call runs only
 * after a yes. An approved permission says `duration`, no wider than it was asked.
 */
export const AiApprovalDecidedSchema = z
  .strictObject({
    signal: z.literal("approval_decided"),
    ask: AiApprovalAskSchema,
    approved: z.boolean(),
    by: z.string(),
    reason: z.string().default(""),
    duration: AiApprovalDurationSchema.nullable().default(null),
    toolUseId: z.string().nullable().default(null),
    /** Nobody was asked: the run allowed it, or a yes given earlier still held. */
    automatic: z.boolean().default(false),
  })
  .readonly();
export type AiApprovalDecided = z.infer<typeof AiApprovalDecidedSchema>;

/** A person is being asked the questions of `ask`, for the tool call `toolUseId` (an `ask_user_question` call). */
export const AiQuestionAskedSchema = z
  .strictObject({
    signal: z.literal("question_asked"),
    toolUseId: z.string(),
    ask: AiQuestionAskSchema,
    deadline,
  })
  .readonly();
export type AiQuestionAsked = z.infer<typeof AiQuestionAskedSchema>;

/** The person answered the questions (or chose not to: `answer.outcome` says). It is on the record. */
export const AiQuestionAnsweredSchema = z
  .strictObject({
    signal: z.literal("question_answered"),
    toolUseId: z.string(),
    ask: AiQuestionAskSchema,
    answer: answerOnTheWire,
  })
  .readonly();
export type AiQuestionAnswered = z.infer<typeof AiQuestionAnsweredSchema>;

/** Nobody answered the questions within `seconds`. Nothing is filled in. */
export const AiQuestionExpiredSchema = z
  .strictObject({
    signal: z.literal("question_expired"),
    toolUseId: z.string(),
    ask: AiQuestionAskSchema,
    seconds: z.number(),
  })
  .readonly();
export type AiQuestionExpired = z.infer<typeof AiQuestionExpiredSchema>;

/** The harness reported a title for the session (e.g. ACP `session_info_update`, Codex `thread/name/updated`). */
export const AiSessionTitledSchema = z
  .strictObject({ signal: z.literal("session_titled"), title: z.string().min(1) })
  .readonly();
export type AiSessionTitled = z.infer<typeof AiSessionTitledSchema>;

/**
 * What the harness says of the turn as a whole, as it says it: its own session id, its version, the models it used,
 * where it ran, its count of turns, and the vendor's cost (information, never spend). Reported once, before the end.
 */
export const AiHarnessReportedSchema = z
  .strictObject({
    signal: z.literal("harness_reported"),
    sessionId: z.string().nullable().default(null),
    version: z.string().nullable().default(null),
    models: z.array(z.string()).readonly().default([]),
    route: z.string().nullable().default(null),
    turns: z.number().int().nullable().default(null),
    costUsd: z.number().nullable().default(null),
  })
  .readonly();
export type AiHarnessReported = z.infer<typeof AiHarnessReportedSchema>;

/** How a harness ends a turn: every outcome but `suspended` (a harness cannot wait on a person across a resume). */
export const AiHarnessOutcomeSchema = z.enum([
  AiTurnOutcome.Completed,
  AiTurnOutcome.Exhausted,
  AiTurnOutcome.Failed,
  AiTurnOutcome.Canceled,
]);
export type AiHarnessOutcome = z.infer<typeof AiHarnessOutcomeSchema>;

/**
 * The turn is over, and how. `cause` is the label, when the harness knows it better than `error` says
 * (`records/Cause.ts`).
 */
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

export type AiHarnessSignal =
  | AiModelStarted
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

/** Every signal on the wire (`signalOf` reads it back). */
export const AiHarnessSignalSchema = z.discriminatedUnion("signal", [
  AiModelStartedSchema,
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

// ── constructors: the dataclasses' positional fields and their defaults ─────────────────────────────

export function aiModelStarted(messageId: string, address: string): AiModelStarted {
  return { signal: "model_started", messageId, address };
}

export function aiModelDelta(messageId: string, delta: AiDelta): AiModelDelta {
  return { signal: "model_delta", messageId, delta };
}

export function aiModelFinished(generation: AiTurn): AiModelFinished {
  return { signal: "model_finished", generation };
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
    version?: string | null;
    models?: readonly string[];
    route?: string | null;
    turns?: number | null;
    costUsd?: number | null;
  } = {},
): AiHarnessReported {
  return {
    signal: "harness_reported",
    sessionId: fields.sessionId ?? null,
    version: fields.version ?? null,
    models: fields.models ?? [],
    route: fields.route ?? null,
    turns: fields.turns ?? null,
    costUsd: fields.costUsd ?? null,
  };
}

/**
 * The end of a harness's turn. One overload per status, so a field the status does not allow (`exhaustedBy` on a failed
 * end, an `error` on a completed one) does not compile.
 */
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
