import { z } from "zod";

import { AiAnswerSchema, AiApprovalAskSchema, AiQuestionAskSchema } from "@agent-harness/core/ask/index";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiMessageSchema } from "@agent-harness/core/Messages";
import { AiToolCallSchema } from "../tools/Call";
import { AiTurnSpendSchema } from "./Context";

/**
 * A turn that stopped without ending: what it waits on, and what arrives for it.
 *
 * A turn **suspends** when it needs a person (an approval, a question) for longer than a process will hold it. Nothing of
 * the turn is lost and nothing is closed: the transcript keeps its open calls, and the run returns an `AiSuspension`
 * saying where it stopped (`node`, the one to enter again), what it waits on (`waiting`) and the little of the turn that
 * is not in the transcript (its id, when it started, what it had spent, whom it is for, where its own messages begin). A
 * host stores the transcript and the suspension; `AiAgent.resume` takes both back, with what arrived, and the turn goes
 * on, in any process.
 *
 * What arrives is an `AiResolution`: a person's `AiAnswer` (an approval's yes or no, a question's replies), `AiExpired`
 * (the deadline passed without one), or `AiCancelResume` (the turn is abandoned). An answer is checked against the ask it
 * answers, exactly as a hold checks it. An ask's id is the call's (`approve:<tool_use_id>`, `ask:<tool_use_id>`), so asking
 * again after a resume is the same ask, and a repeated resolution is recognised.
 */

export const AiWaitingKindSchema = z.enum(["approval", "question"]);
export type AiWaitingKind = z.infer<typeof AiWaitingKindSchema>;

/** One thing a suspended turn waits on: an approval of a call, or the questions of one. */
export const AiWaitingOnSchema = z
  .strictObject({
    kind: AiWaitingKindSchema,
    /** What the person is shown. */
    ask: z.discriminatedUnion("kind", [AiApprovalAskSchema, AiQuestionAskSchema]),
    /** The call it is about, as it was when asked. */
    call: AiToolCallSchema,
    /** Past it, a host resolves it as `AiExpired`; `null` waits as long as it takes. */
    deadline: z.date().nullable().default(null),
  })
  .readonly();
export type AiWaitingOn = z.infer<typeof AiWaitingOnSchema>;

/** The id of what is waited on: its ask's. */
export function aiWaitingOnId(waiting: AiWaitingOn): string {
  return waiting.ask.id;
}

/**
 * Where a turn stopped, and what it waits on. The response of a suspended turn carries one.
 */
export const AiSuspensionSchema = z
  .strictObject({
    /** The node to enter again: it reads each call's state from the transcript. */
    node: z.string().min(1),
    since: z.date(),
    /** At least one. */
    waiting: z
      .array(AiWaitingOnSchema)
      .readonly()
      .default(() => []),
    turnId: z.string().min(1),
    /** When the turn began, before any suspension. */
    startedAt: z.date(),
    /** The index in the transcript where this turn's own messages begin (its user message). */
    turnStart: z.number().int().min(0),
    /** That message's id: a resume checks the transcript it is given is this turn's. */
    userMessageId: z.string().min(1),
    /** What the turn had used, with the time it waited until now. */
    spend: AiTurnSpendSchema,
    caller: AiCallerSchema.nullable().default(null),
    conversationId: z.string().nullable().default(null),
    /** The last event number the turn emitted: a resume numbers on from it. */
    seq: z.number().int().min(1),
  })
  .superRefine((suspension, ctx) => {
    if (suspension.waiting.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "a suspended turn waits on at least one thing",
      });
    }
  })
  .readonly();
export type AiSuspension = z.infer<typeof AiSuspensionSchema>;

/** What the turn waits on under this ask id, or `null`. */
export function aiSuspensionAsked(suspension: AiSuspension, askId: string): AiWaitingOn | null {
  return suspension.waiting.find((w) => aiWaitingOnId(w) === askId) ?? null;
}

/**
 * The deadline of an ask passed and nobody answered: an approval is denied by `timeout` (the turn fails, as an unanswered
 * hold does), a question is told to the model as unanswered and the turn goes on.
 */
export const AiExpiredSchema = z
  .strictObject({
    kind: z.literal("expired").default("expired"),
    askId: z.string().min(1),
  })
  .readonly();
export type AiExpired = z.infer<typeof AiExpiredSchema>;

/** The suspended turn is abandoned: it is resumed only to be closed `canceled`, its open calls answered. */
export const AiCancelResumeSchema = z
  .strictObject({
    kind: z.literal("cancel").default("cancel"),
    reason: z.string().min(1).default("canceled"),
  })
  .readonly();
export type AiCancelResume = z.infer<typeof AiCancelResumeSchema>;

/**
 * Stop waiting for what the turn waited on, and do this instead: the waiting calls are abandoned (answered with an error
 * that says why, the tool never runs), `message` is said, and the turn starts again from its entry. It is how a person
 * steers a turn that waits (`redirect`). `ref` is the host's reference for the request, carried on the events it makes.
 */
export const AiRedirectSchema = z
  .strictObject({
    kind: z.literal("redirect").default("redirect"),
    message: AiMessageSchema,
    reason: z.string().min(1).default("the request changed"),
    by: z.string().nullable().default(null),
    ref: z.string().nullable().default(null),
  })
  .readonly();
export type AiRedirect = z.infer<typeof AiRedirectSchema>;

/** What arrives for a suspended turn. */
export const AiResolutionSchema = z.union([AiAnswerSchema, AiExpiredSchema, AiCancelResumeSchema, AiRedirectSchema]);
export type AiResolution = z.infer<typeof AiResolutionSchema>;

/** Which kind of resolution: `answer` for a person's `AiAnswer`, else the `kind` of the others. */
export function aiResolutionKind(resolution: AiResolution): "answer" | "expired" | "cancel" | "redirect" {
  return "kind" in resolution ? resolution.kind : "answer";
}
