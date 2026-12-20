import { AcpStopReason } from "@agent-harness/acp";
import { AiBudgetDimension, AiTurnOutcome, type AiTurnEnd } from "@agent-harness/agent";
import { assertNever, AiCallErrorKind } from "@agent-harness/core";

export const TurnEndResultKind = {
  Stop: "stop",
  Error: "error",
  Suspended: "suspended",
} as const;
export type TurnEndResultKind = (typeof TurnEndResultKind)[keyof typeof TurnEndResultKind];

export type TurnEndResult =
  | { readonly kind: typeof TurnEndResultKind.Stop; readonly stopReason: AcpStopReason }
  | { readonly kind: typeof TurnEndResultKind.Error; readonly message: string }
  | { readonly kind: typeof TurnEndResultKind.Suspended };

const stop = (stopReason: AcpStopReason): TurnEndResult => ({ kind: TurnEndResultKind.Stop, stopReason });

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
