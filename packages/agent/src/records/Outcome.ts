import { z } from "zod";
import { assertNever } from "@agent-harness/protocol/Never";

export const AiTurnOutcome = {
  Completed: "completed",
  Exhausted: "exhausted",
  Failed: "failed",
  Canceled: "canceled",
  Suspended: "suspended",
} as const;
export type AiTurnOutcome = (typeof AiTurnOutcome)[keyof typeof AiTurnOutcome];
export const AiTurnOutcomeSchema = z.enum(AiTurnOutcome);

export function aiTurnOutcomeHasNoCause(status: AiTurnOutcome): boolean {
  switch (status) {
    case AiTurnOutcome.Completed:
    case AiTurnOutcome.Suspended:
      return true;
    case AiTurnOutcome.Exhausted:
    case AiTurnOutcome.Failed:
    case AiTurnOutcome.Canceled:
      return false;
    default:
      return assertNever(status, "turn outcome");
  }
}
