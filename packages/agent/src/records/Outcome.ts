import { z } from "zod";
import { assertNever } from "@agent-harness/protocol/Never";

/**
 * How a turn ends: the engine's part of the turn's state.
 *
 * The engine fixes one thing: the ways a turn ends, `AiTurnOutcome`, and the one way it stops without ending
 * (`Suspended`). Everything else is the graph's. Which node is running is the graph's, and is in the events; the turn
 * carries only the pass it is on. Ending is always possible, from anywhere, so a cancel, a spent budget and the closer
 * work in every graph.
 *
 * The four terminal states are the same in every graph, and `Suspended` is not an end: the turn waits for a person, with
 * its open calls left open, and `AiAgent.resume` takes it up again.
 */
export const AiTurnOutcome = {
  Completed: "completed",
  Exhausted: "exhausted",
  Failed: "failed",
  Canceled: "canceled",
  Suspended: "suspended",
} as const;
export type AiTurnOutcome = (typeof AiTurnOutcome)[keyof typeof AiTurnOutcome];
export const AiTurnOutcomeSchema = z.enum(AiTurnOutcome);

/**
 * Whether an outcome carries no `cause`: the turn did not fail to complete. `completed` and `suspended` (a wait is not an
 * end) are the two; every other outcome is labelled. The one place that list is written (the cause, the response and the
 * turn end all ask it).
 */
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
