import { assertNever } from "./Never";
import type { TURN_STATES } from "./wire/Views";

/**
 * The state of a delegate (a sub-agent's session) as the Agents pane shows it, from facts every reader has: the server fills
 * `agent_state` of `sessions.delegates` with it and the app computes the same from a live event. One pure function, no I/O.
 * The table is in docs/AGENT_SESSIONS.md ("Agent states").
 */
export const DelegateState = {
  /** A turn is queued, running or waiting on a tool. */
  Working: "working",
  /** A person must answer: an approval is pending, or the turn waits for input. */
  Blocked: "blocked",
  /** The turn ended with a final answer the person has not looked at yet. */
  Done: "done",
  /** The turn ended with a final answer and the person has looked at it. */
  Idle: "idle",
  /** No turn, or the turn did not end well (see `DelegateStateCause`), or it went quiet. */
  Unknown: "unknown",
} as const;
export type DelegateState = (typeof DelegateState)[keyof typeof DelegateState];

/** Why a delegate is `unknown`; null for every other state. */
export const DelegateStateCause = {
  NoTurn: "no_turn",
  Failed: "failed",
  Exhausted: "exhausted",
  TimedOut: "timed_out",
  Canceled: "canceled",
  /** A running turn whose last event is older than `STALE_LIMIT_SECONDS`. */
  Stale: "stale",
} as const;
export type DelegateStateCause = (typeof DelegateStateCause)[keyof typeof DelegateStateCause];

/** A running turn with no event for this long is `unknown` with cause `stale` (the runner beats far more often). */
export const STALE_LIMIT_SECONDS = 600;

/** The turn states of the wire (`TURN_STATES`), by name: what `SessionTurnState` of the sessions package holds too. */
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

/** A moment as the server (a `Date`) or the wire (an ISO string) holds it. */
export type DelegateMoment = Date | string;

export type DelegateStateInput = {
  /** The newest turn's state; null when the session has no turn. */
  readonly turnState: WireTurnState | null;
  readonly pendingApprovals: number;
  /** When the newest turn ended; null while it is open. */
  readonly endedAt: DelegateMoment | null;
  /** When the viewer last opened the session; null when never. */
  readonly viewedAt: DelegateMoment | null;
  /** The newest sign of life of the turn; null when unknown. */
  readonly lastEventAt: DelegateMoment | null;
  readonly now: DelegateMoment;
};

export type DelegateStateResult = { readonly state: DelegateState; readonly cause: DelegateStateCause | null };

function ms(moment: DelegateMoment): number {
  return typeof moment === "string" ? Date.parse(moment) : moment.getTime();
}

const unknown = (cause: DelegateStateCause): DelegateStateResult => ({ state: DelegateState.Unknown, cause });
const plain = (state: DelegateState): DelegateStateResult => ({ state, cause: null });

/**
 * The state of a delegate and, for `unknown`, the cause. A pending approval makes an open turn `blocked` (it wins over
 * `working`); a failed, exhausted, timed-out or canceled turn is `unknown` with its cause, never `idle`.
 */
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
