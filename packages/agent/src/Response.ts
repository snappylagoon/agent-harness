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

/**
 * `AiAgentResponse`: what a run returns, shaped like a Responses-API response.
 *
 * The response is what the record is written from; `turn.ended` only announces it. A run returns one for its own failures
 * (a model error, a dead executor, a failed commit, a refused request) and its `context` is what `request({ previous })`
 * continues from.
 */

/**
 * A response that did not complete and says no cause gets one from its status, error, budget and reason: the type never
 * refuses a missing label (`safeCauseOfEnd` cannot throw), and `completed`/`suspended` keep none.
 */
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
    return data; // the field's own validation says why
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
        /** The turn's id. */
        id: z.string().min(1),
        agent: AiAgentIdentitySchema,
        /** The response this one continued. */
        previousId: z.string().nullable().default(null),
        /** The conversation it belongs to: the owner's, else the first turn's id. */
        conversationId: z.string().nullable().default(null),
        /** Whom the turn was for: `usage` and `spend` are theirs. */
        caller: AiCallerSchema.nullable().default(null),
        status: AiTurnOutcomeSchema,
        /** When `exhausted`. */
        exhaustedBy: AiBudgetDimensionSchema.nullable().default(null),
        /** When `failed`. */
        error: AiCallErrorSchema.nullable().default(null),
        /** Why it did not complete: the cancel's reason, a person's decline, what was spent. */
        reason: z.string().nullable().default(null),
        /**
         * Why it did not complete, labelled: `null` exactly for `completed` and `suspended`. A response built without one
         * (an older runtime's, a path that said only `error`) is given one from what it says.
         */
        cause: AiTurnCauseSchema.nullable().default(null),
        /** The address the turn ran on. */
        model: z.string(),
        /** The turn's messages after the user's. */
        output: z
          .array(AiMessageSchema)
          .readonly()
          .default(() => []),
        /** The final assistant message, when `completed`. */
        answer: AiMessageSchema.nullable().default(null),
        usage: AiUsageSchema.default(() => ZERO_USAGE),
        spend: AiTurnSpendSchema.default(() => AiTurnSpendSchema.parse({})),
        createdAt: z.date(),
        endedAt: z.date(),
        metadata: z.record(z.string(), z.string()).default(() => ({})),
        /** `null` only for a request refused before a turn began. */
        context: AiAgentContextSchema.nullable().default(null),
        /** The last seq emitted; 0 when nothing was. */
        seq: z.number().int().min(0).default(0),
        /** When `suspended`: where it stopped and what it waits on. */
        suspension: AiSuspensionSchema.nullable().default(null),
        /** The trace its spans are in (`core/Tracing.ts`), when spans are recorded. */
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

/**
 * The turn's end as the response carries it: `AiTurnEnd` (one member per status, with only the fields the status allows),
 * plus the `answer`, which only a completed response can have. The JSON is the same as the flat record always was.
 */
export type AiAgentResponseEnd =
  | (AiTurnCompleted & { readonly answer: AiAgentResponseFields["answer"] })
  | (Exclude<AiTurnEnd, AiTurnCompleted> & { readonly answer: null });

/** A response: its fields and its end, a union on `status`. */
export type AiAgentResponse = Readonly<Omit<AiAgentResponseFields, keyof AiAgentResponseEnd>> & AiAgentResponseEnd;

/**
 * What parses a response. The schema checks the same invariants as the type states (a cause exactly when the turn did not
 * complete, an error exactly when it failed, and so on), because a response also arrives as stored or wire JSON.
 */
export const AiAgentResponseSchema = responseSchema as unknown as z.ZodType<AiAgentResponse, unknown>;

/** The answer's text: what a person reads of this response. Empty when there is no answer. */
export function aiAgentResponseOutputText(response: AiAgentResponse): string {
  return response.answer !== null ? aiMessageText(response.answer) : "";
}
