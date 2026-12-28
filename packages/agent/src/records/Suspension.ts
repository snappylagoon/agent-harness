import { z } from "zod";

import { AiAnswerSchema, AiApprovalAskSchema, AiQuestionAskSchema } from "@agent-harness/core/Authoring";
import { AiCallerSchema } from "@agent-harness/core/Authoring";
import { AiMessageSchema } from "@agent-harness/core/Authoring";
import { AiToolCallSchema } from "../tools/Call";
import { AiTurnSpendSchema } from "./Context";


export const AiWaitingKindSchema = z.enum(["approval", "question"]);
export type AiWaitingKind = z.infer<typeof AiWaitingKindSchema>;

export const AiWaitingOnSchema = z
  .strictObject({
    kind: AiWaitingKindSchema,
    ask: z.discriminatedUnion("kind", [AiApprovalAskSchema, AiQuestionAskSchema]),
    call: AiToolCallSchema,
    deadline: z.date().nullable().default(null),
  })
  .readonly();
export type AiWaitingOn = z.infer<typeof AiWaitingOnSchema>;

export function aiWaitingOnId(waiting: AiWaitingOn): string {
  return waiting.ask.id;
}

export const AiSuspensionSchema = z
  .strictObject({
    node: z.string().min(1),
    since: z.date(),
    waiting: z
      .array(AiWaitingOnSchema)
      .readonly()
      .default(() => []),
    turnId: z.string().min(1),
    startedAt: z.date(),
    turnStart: z.number().int().min(0),
    userMessageId: z.string().min(1),
    spend: AiTurnSpendSchema,
    caller: AiCallerSchema.nullable().default(null),
    conversationId: z.string().nullable().default(null),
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

export function aiSuspensionAsked(suspension: AiSuspension, askId: string): AiWaitingOn | null {
  return suspension.waiting.find((w) => aiWaitingOnId(w) === askId) ?? null;
}

export const AiExpiredSchema = z
  .strictObject({
    kind: z.literal("expired").default("expired"),
    askId: z.string().min(1),
  })
  .readonly();
export type AiExpired = z.infer<typeof AiExpiredSchema>;

export const AiCancelResumeSchema = z
  .strictObject({
    kind: z.literal("cancel").default("cancel"),
    reason: z.string().min(1).default("canceled"),
  })
  .readonly();
export type AiCancelResume = z.infer<typeof AiCancelResumeSchema>;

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

export const AiResolutionSchema = z.union([AiAnswerSchema, AiExpiredSchema, AiCancelResumeSchema, AiRedirectSchema]);
export type AiResolution = z.infer<typeof AiResolutionSchema>;

export function aiResolutionKind(resolution: AiResolution): "answer" | "expired" | "cancel" | "redirect" {
  return "kind" in resolution ? resolution.kind : "answer";
}
