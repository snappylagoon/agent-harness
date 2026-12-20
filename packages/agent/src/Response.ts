import { z } from "zod";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiCallErrorSchema } from "@agent-harness/core/Errors";
import { AiUsageSchema } from "@agent-harness/core/generation/index";
import { AiMessageSchema, AiRole, aiMessageText } from "@agent-harness/core/Messages";
import { AiAgentIdentitySchema } from "./AgentIdentity";
import { AiTurnCauseSchema, safeCauseOfEnd } from "./records/Cause";
import { AiAgentContextSchema, AiBudgetDimensionSchema, AiTurnSpendSchema } from "./records/Context";
import { AiTurnOutcome, AiTurnOutcomeSchema, aiTurnOutcomeHasNoCause } from "./records/Outcome";
import type { AiTurnCompleted, AiTurnEnd } from "./records/TurnEnd";
import { AiSuspensionSchema } from "./records/Suspension";
import { ZERO_USAGE } from "./records/Usage";


function aCauseForEveryEnd(data: unknown): unknown {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return data;
  }
  const record = data as Record<string, unknown>;
  if (record.cause !== undefined && record.cause !== null) {
    return data;
  }
  const status = AiTurnOutcomeSchema.safeParse(record.status);
  if (!status.success) {
    return data;
  }
  if (aiTurnOutcomeHasNoCause(status.data)) {
    return data;
  }
  const error = AiCallErrorSchema.safeParse(record.error);
  const exhausted = AiBudgetDimensionSchema.safeParse(record.exhaustedBy);
  const cause = safeCauseOfEnd(status.data, {
    source: "response",
    error: error.success ? error.data : null,
    exhaustedBy: exhausted.success ? exhausted.data : null,
    reason: typeof record.reason === "string" ? record.reason : null,
  });
  return { ...record, cause };
}

const responseSchema = z
  .preprocess(
    aCauseForEveryEnd,
    z
      .strictObject({
        id: z.string().min(1),
        agent: AiAgentIdentitySchema,
        previousId: z.string().nullable().default(null),
        conversationId: z.string().nullable().default(null),
        caller: AiCallerSchema.nullable().default(null),
        status: AiTurnOutcomeSchema,
        exhaustedBy: AiBudgetDimensionSchema.nullable().default(null),
        error: AiCallErrorSchema.nullable().default(null),
        reason: z.string().nullable().default(null),
        cause: AiTurnCauseSchema.nullable().default(null),
        model: z.string(),
        output: z
          .array(AiMessageSchema)
          .readonly()
          .default(() => []),
        answer: AiMessageSchema.nullable().default(null),
        usage: AiUsageSchema.default(() => ZERO_USAGE),
        spend: AiTurnSpendSchema.default(() => AiTurnSpendSchema.parse({})),
        createdAt: z.date(),
        endedAt: z.date(),
        metadata: z.record(z.string(), z.string()).default(() => ({})),
        context: AiAgentContextSchema.nullable().default(null),
        seq: z.number().int().min(0).default(0),
        suspension: AiSuspensionSchema.nullable().default(null),
        traceId: z.string().nullable().default(null),
      })
      .superRefine((response, ctx) => {
        const fail = (message: string): void => ctx.addIssue({ code: "custom", message });
        if ((response.cause === null) !== aiTurnOutcomeHasNoCause(response.status)) {
          return fail("a cause is set exactly when the turn did not complete");
        }
        if ((response.exhaustedBy !== null) !== (response.status === AiTurnOutcome.Exhausted)) {
          return fail("exhausted_by is set exactly when the status is exhausted");
        }
        if ((response.error !== null) !== (response.status === AiTurnOutcome.Failed)) {
          return fail("error is set exactly when the status is failed");
        }
        if (response.answer !== null) {
          if (response.status !== AiTurnOutcome.Completed) {
            return fail("only a completed response has an answer");
          }
          if (response.answer.role !== AiRole.ASSISTANT) {
            return fail("the answer is an assistant message");
          }
        }
        if ((response.suspension !== null) !== (response.status === AiTurnOutcome.Suspended)) {
          return fail("a suspension is set exactly when the status is suspended");
        }
        if (response.context === null && response.status !== AiTurnOutcome.Failed) {
          return fail("only a refused request ends without a context");
        }
        if (response.endedAt.getTime() < response.createdAt.getTime()) {
          return fail("a response cannot end before it was created");
        }
      }),
  )
  .readonly();

type AiAgentResponseFields = z.infer<typeof responseSchema>;

export type AiAgentResponseEnd =
  | (AiTurnCompleted & { readonly answer: AiAgentResponseFields["answer"] })
  | (Exclude<AiTurnEnd, AiTurnCompleted> & { readonly answer: null });

export type AiAgentResponse = Readonly<Omit<AiAgentResponseFields, keyof AiAgentResponseEnd>> & AiAgentResponseEnd;

export const AiAgentResponseSchema = responseSchema as unknown as z.ZodType<AiAgentResponse, unknown>;

export function aiAgentResponseOutputText(response: AiAgentResponse): string {
  return response.answer !== null ? aiMessageText(response.answer) : "";
}
