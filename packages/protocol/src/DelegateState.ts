import { assertNever } from "./Never";
import type { TURN_STATES } from "./wire/Views";

export const DelegateState = {
  Working: "working",
  Blocked: "blocked",
  Done: "done",
  Idle: "idle",
  Unknown: "unknown",
} as const;
export type DelegateState = (typeof DelegateState)[keyof typeof DelegateState];

export const DelegateStateCause = {
  NoTurn: "no_turn",
  Failed: "failed",
  Exhausted: "exhausted",
  TimedOut: "timed_out",
  Canceled: "canceled",
  Stale: "stale",
} as const;
export type DelegateStateCause = (typeof DelegateStateCause)[keyof typeof DelegateStateCause];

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

export type DelegateMoment = Date | string;

export type DelegateStateInput = {
  readonly turnState: WireTurnState | null;
  readonly pendingApprovals: number;
  readonly endedAt: DelegateMoment | null;
  readonly viewedAt: DelegateMoment | null;
  readonly lastEventAt: DelegateMoment | null;
  readonly now: DelegateMoment;
};

export type DelegateStateResult = { readonly state: DelegateState; readonly cause: DelegateStateCause | null };

function ms(moment: DelegateMoment): number {
  return typeof moment === "string" ? Date.parse(moment) : moment.getTime();
}

const unknown = (cause: DelegateStateCause): DelegateStateResult => ({ state: DelegateState.Unknown, cause });
const plain = (state: DelegateState): DelegateStateResult => ({ state, cause: null });

export function delegateState(input: DelegateStateInput): DelegateStateResult {
  const { turnState } = input;
  if (turnState === null) {
    return unknown(DelegateStateCause.NoTurn);
  }
  const stale = (): boolean => input.lastEventAt !== null && ms(input.now) - ms(input.lastEventAt) > STALE_LIMIT_SECONDS * 1000;
  const waiting = input.pendingApprovals > 0;
  switch (turnState) {
    case WireTurnState.Pending:
      return plain(waiting ? DelegateState.Blocked : DelegateState.Working);
    case WireTurnState.Running:
    case WireTurnState.AwaitingTool:
      if (waiting) {
        return plain(DelegateState.Blocked);
      }
      return stale() ? unknown(DelegateStateCause.Stale) : plain(DelegateState.Working);
    case WireTurnState.AwaitingApproval:
    case WireTurnState.AwaitingInput:
      return plain(DelegateState.Blocked);
    case WireTurnState.FinalAnswer: {
      const unseen = input.viewedAt === null || input.endedAt === null || ms(input.endedAt) > ms(input.viewedAt);
      return plain(unseen ? DelegateState.Done : DelegateState.Idle);
    }
    case WireTurnState.Failed:
      return unknown(DelegateStateCause.Failed);
    case WireTurnState.Exhausted:
      return unknown(DelegateStateCause.Exhausted);
    case WireTurnState.TimedOut:
      return unknown(DelegateStateCause.TimedOut);
    case WireTurnState.Canceled:
      return unknown(DelegateStateCause.Canceled);
    default:
      return assertNever(turnState, "turn state");
  }
}
