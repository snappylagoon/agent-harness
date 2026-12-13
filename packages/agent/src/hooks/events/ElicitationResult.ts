import { z } from "zod";

import { AiAgentEventKind } from "../../events/Kinds";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";
import { OPTIONAL_TOOL_CALL_SHAPE, optionalToolCallFields } from "../Projections";

/** What became of an ask: `ask.answered`, `ask.declined` or `ask.expired`. */
export const ElicitationResultPayloadSchema = hookPayload(HookEvent.ElicitationResult, {
  result: z.enum(["answered", "declined", "expired"]),
  ask_id: z.string().min(1),
  ...OPTIONAL_TOOL_CALL_SHAPE,
  /** Who answered or declined; `null` when nobody did (`expired`). */
  by: z.string().nullable(),
  /** The reason of a decline. */
  reason: z.string().nullable(),
  replies: z.array(z.strictObject({ question_id: z.string(), chosen: z.array(z.string()), custom: z.string().nullable() })),
  /** The wait that passed, for `expired`. */
  seconds: z.number().nullable(),
});
export type ElicitationResultPayload = z.infer<typeof ElicitationResultPayloadSchema>;

export const ElicitationResult = {
  name: HookEvent.ElicitationResult,
  group: HookGroup.UserInteraction,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [AiAgentEventKind.AskAnswered, AiAgentEventKind.AskDeclined, AiAgentEventKind.AskExpired], place: null },
  matcherField: "result",
  modifies: { input: null, output: null },
  schema: ElicitationResultPayloadSchema,
  fromLoop: (event) => {
    if (event.kind === AiAgentEventKind.AskExpired) {
      return {
        result: "expired",
        ask_id: event.ask.id,
        ...optionalToolCallFields(event.call),
        by: null,
        reason: null,
        replies: [],
        seconds: event.seconds,
      };
    }
    if (event.kind !== AiAgentEventKind.AskAnswered && event.kind !== AiAgentEventKind.AskDeclined) {
      return null;
    }
    const declined = event.kind === AiAgentEventKind.AskDeclined;
    return {
      result: declined ? "declined" : "answered",
      ask_id: event.ask.id,
      ...optionalToolCallFields(event.call),
      by: event.answer.by,
      reason: declined ? event.answer.reason : null,
      replies: event.answer.replies.map((reply) => ({
        question_id: reply.questionId,
        chosen: [...reply.chosen],
        custom: reply.custom,
      })),
      seconds: null,
    };
  },
} as const satisfies HookEventDescriptor;
