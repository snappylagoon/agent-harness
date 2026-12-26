import { assertNever } from "./Never";
import type { TURN_STATES } from "./wire/Views";

export const AssignmentState = {
  Working: "working",
  Blocked: "blocked",
  Done: "done",
  Idle: "idle",
  Unknown: "unknown",
} as const;
export type AssignmentState = (typeof AssignmentState)[keyof typeof AssignmentState];

export const AssignmentStateCause = {
  NoTurn: "no_turn",
  Failed: "failed",
  Exhausted: "exhausted",
  TimedOut: "timed_out",
  Canceled: "canceled",
  Stale: "stale",
} as const;
export type AssignmentStateCause = (typeof AssignmentStateCause)[keyof typeof AssignmentStateCause];

export const STALE_LIMIT_SECONDS = 600;

export const WireTurnState = {
  Pending: "pending",
  Running: "running",
  AwaitingApproval: "awaiting_approval",
  AwaitingInput: "awaiting_input",
  AwaitingTool: "awaiting_tool",
  FinalAnswer: "final_answer",
  Exhausted: "exhausted",
  Failed: "failed",
  Canceled: "canceled",
  TimedOut: "timed_out",
} as const satisfies Record<string, (typeof TURN_STATES)[number]>;
export type WireTurnState = (typeof WireTurnState)[keyof typeof WireTurnState];

export type AssignmentMoment = Date | string;

export type AssignmentStateInput = {
  readonly turnState: WireTurnState | null;
  readonly pendingApprovals: number;
  readonly endedAt: AssignmentMoment | null;
  readonly viewedAt: AssignmentMoment | null;
  readonly lastEventAt: AssignmentMoment | null;
  readonly now: AssignmentMoment;
};

export type AssignmentStateResult = { readonly state: AssignmentState; readonly cause: AssignmentStateCause | null };

function ms(moment: AssignmentMoment): number {
  return typeof moment === "string" ? Date.parse(moment) : moment.getTime();
}

const unknown = (cause: AssignmentStateCause): AssignmentStateResult => ({ state: AssignmentState.Unknown, cause });
const plain = (state: AssignmentState): AssignmentStateResult => ({ state, cause: null });

export function assignmentState(input: AssignmentStateInput): AssignmentStateResult {
  const { turnState } = input;
  if (turnState === null) {
    return unknown(AssignmentStateCause.NoTurn);
  }
  const stale = (): boolean => input.lastEventAt !== null && ms(input.now) - ms(input.lastEventAt) > STALE_LIMIT_SECONDS * 1000;
  const waiting = input.pendingApprovals > 0;
  switch (turnState) {
    case WireTurnState.Pending:
      return plain(waiting ? AssignmentState.Blocked : AssignmentState.Working);
    case WireTurnState.Running:
    case WireTurnState.AwaitingTool:
      if (waiting) {
        return plain(AssignmentState.Blocked);
      }
      return stale() ? unknown(AssignmentStateCause.Stale) : plain(AssignmentState.Working);
    case WireTurnState.AwaitingApproval:
    case WireTurnState.AwaitingInput:
      return plain(AssignmentState.Blocked);
    case WireTurnState.FinalAnswer: {
      const unseen = input.viewedAt === null || input.endedAt === null || ms(input.endedAt) > ms(input.viewedAt);
      return plain(unseen ? AssignmentState.Done : AssignmentState.Idle);
    }
    case WireTurnState.Failed:
      return unknown(AssignmentStateCause.Failed);
    case WireTurnState.Exhausted:
      return unknown(AssignmentStateCause.Exhausted);
    case WireTurnState.TimedOut:
      return unknown(AssignmentStateCause.TimedOut);
    case WireTurnState.Canceled:
      return unknown(AssignmentStateCause.Canceled);
    default:
      return assertNever(turnState, "turn state");
  }
}
