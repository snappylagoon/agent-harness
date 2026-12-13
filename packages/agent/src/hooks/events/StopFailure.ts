import { z } from "zod";

import { AiAgentEventKind } from "../../events/Kinds";
import { AiTurnOutcome } from "../../records/Outcome";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/** The ways a turn ends without an answer; `suspended` is not an end, and `completed` is not a failure. */
const FAILED_STATES = [AiTurnOutcome.Failed, AiTurnOutcome.Exhausted, AiTurnOutcome.Canceled] as const;

/**
 * A turn ends without an answer: a model failure, a spent budget (its dimension in `exhausted_by`), or a cancel. From
 * `turn.ended`; the model's final error (`model.failed`) is in `error` of the same event, so it is not a second firing.
 */
export const StopFailurePayloadSchema = hookPayload(HookEvent.StopFailure, {
  state: z.enum(FAILED_STATES),
  reason: z.string().nullable(),
  exhausted_by: z.string().nullable(),
  error: z.strictObject({ kind: z.string(), code: z.string(), message: z.string(), retryable: z.boolean() }).nullable(),
  cause: z
    .strictObject({ category: z.string(), code: z.string(), message: z.string(), retryable: z.boolean(), source: z.string() })
    .nullable(),
});
export type StopFailurePayload = z.infer<typeof StopFailurePayloadSchema>;

export const StopFailure = {
  name: HookEvent.StopFailure,
  group: HookGroup.PromptAndTurn,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [AiAgentEventKind.TurnEnded], place: null },
  matcherField: "state",
  modifies: { input: null, output: null },
  schema: StopFailurePayloadSchema,
  fromLoop: (event) => {
    if (event.kind !== AiAgentEventKind.TurnEnded || !(FAILED_STATES as readonly string[]).includes(event.state)) {
      return null;
    }
    return {
      state: event.state,
      reason: event.reason,
      exhausted_by: event.exhaustedBy,
      error:
        event.error === null
          ? null
          : { kind: event.error.kind, code: event.error.code, message: event.error.message, retryable: event.error.retryable },
      cause:
        event.cause === null
          ? null
          : {
              category: event.cause.category,
              code: event.cause.code,
              message: event.cause.message,
              retryable: event.cause.retryable,
              source: event.cause.source,
            },
    };
  },
} as const satisfies HookEventDescriptor;
