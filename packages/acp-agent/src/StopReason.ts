import { AcpStopReason } from "@agent-harness/acp";
import { AiBudgetDimension } from "@agent-harness/agent/records/Context";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import type { AiTurnEnd } from "@agent-harness/agent/records/TurnEnd";
import { assertNever } from "@agent-harness/core";
import { AiCallErrorKind } from "@agent-harness/core/Errors";

/** What a turn end means for the open `session/prompt`. */
export const TurnEndResultKind = {
  /** Answer the prompt with this stop reason. */
  Stop: "stop",
  /** Answer the prompt with a JSON-RPC error. */
  Error: "error",
  /** Not an end: the turn waits for a person; the prompt stays open. */
  Suspended: "suspended",
} as const;
export type TurnEndResultKind = (typeof TurnEndResultKind)[keyof typeof TurnEndResultKind];

export type TurnEndResult =
  | { readonly kind: typeof TurnEndResultKind.Stop; readonly stopReason: AcpStopReason }
  | { readonly kind: typeof TurnEndResultKind.Error; readonly message: string }
  | { readonly kind: typeof TurnEndResultKind.Suspended };

const stop = (stopReason: AcpStopReason): TurnEndResult => ({ kind: TurnEndResultKind.Stop, stopReason });

/**
 * The one table from `AiTurnEnd` to the ACP stop reason.
 *
 * | status | result |
 * |---|---|
 * | completed | end_turn |
 * | canceled | cancelled |
 * | exhausted, `tokens` | max_tokens |
 * | exhausted, `steps` | max_turn_requests (each step is one model request) |
 * | exhausted, `cost` or `seconds` | max_turn_requests (ACP has no cost or time reason; this is the closest "the agent's allowance ran out") |
 * | failed, `content_filter` | refusal |
 * | failed, any other error | error (the prompt is answered with a JSON-RPC error) |
 * | suspended | suspended (the prompt stays open) |
 */
export function stopReasonOf(end: AiTurnEnd): TurnEndResult {
  switch (end.status) {
    case AiTurnOutcome.Completed:
      return stop(AcpStopReason.EndTurn);
    case AiTurnOutcome.Canceled:
      return stop(AcpStopReason.Cancelled);
    case AiTurnOutcome.Exhausted:
      return stop(exhaustedStopReason(end.exhaustedBy));
    case AiTurnOutcome.Failed:
      return end.error.kind === AiCallErrorKind.ContentFilter
        ? stop(AcpStopReason.Refusal)
        : { kind: TurnEndResultKind.Error, message: end.error.message || end.reason || end.error.code };
    case AiTurnOutcome.Suspended:
      return { kind: TurnEndResultKind.Suspended };
    default:
      return assertNever(end);
  }
}

function exhaustedStopReason(dimension: AiBudgetDimension): AcpStopReason {
  switch (dimension) {
    case AiBudgetDimension.Tokens:
      return AcpStopReason.MaxTokens;
    case AiBudgetDimension.Steps:
    case AiBudgetDimension.Cost:
    case AiBudgetDimension.Seconds:
      return AcpStopReason.MaxTurnRequests;
    default:
      return assertNever(dimension);
  }
}
