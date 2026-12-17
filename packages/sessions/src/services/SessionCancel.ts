/**
 * Cancelling a turn from any process: `requestCancel`.
 *
 * `SessionRun.cancel` reaches only a turn running in the same process. A run's cancel arrives at whichever API task gets the
 * request, and the turn may be running in another process, or not be running at all yet. So a cancel is **written down**, and
 * the turn's own process acts on what it finds:
 *
 * - a `pending` turn nobody has claimed is closed `canceled` at once, in one atomic update (a worker that claims it at the
 *   same moment either wins, and then the cancel is a mark on a running turn, or loses, and finds it closed);
 * - a turn that is running (or waiting) gets a mark, `cancelRequestedAt` and `cancelReason`. Its process looks for the mark
 *   every `SessionEnv.cancelPollSeconds` (the same check as the heartbeat) and stops the loop, which ends `canceled` as it
 *   does for an in-process cancel, with its open calls answered. Until it has, the turn is `cancelling`
 *   (`sessionTurnCancelling`);
 * - a turn that has ended is not changed, and a second cancel is not a second cancel.
 *
 * Who asked is recorded: the host decides it from the authenticated caller (`actor`, never a param) and the service writes ONE
 * `cancel` row of `turn_actions` in the same unit, before the write that emits the event, so `turn.cancel_requested` and
 * `turn.cancelled` read the actor from it. A system cancel (`by: "system"`, a sweep, a sub-agent's end) records no row: its
 * events carry a null actor. A cancel of an ended turn, or a second cancel of a marked one, records nothing.
 *
 * | State                              | Event  | Next                                              | Recorded                                          |
 * | ---------------------------------- | ------ | ------------------------------------------------- | ------------------------------------------------- |
 * | `pending`                          | cancel | `canceled`                                        | `cancel` action; `turn.cancelled` with the actor    |
 * | `awaiting_input`, `awaiting_tool`  | cancel | `canceled`                                        | same                                              |
 * | `running`, `awaiting_approval`     | cancel | mark, then `canceled` at the worker               | `turn.cancel_requested` now, `turn.cancelled` later |
 * | terminal                           | cancel | unchanged (`changed: false`)                      | nothing                                           |
 *
 * If the process that was running the turn has died, the sweeper (`recoverStaleTurns`) closes it `canceled` and not
 * `failed`, because the cancel was asked for. **It does not commit**: the caller does, and until then no process can see the
 * mark.
 */

import { AiCauseCode, type AiTurnCause, missingCause, safeCause, turnCause } from "@agent-harness/agent/records/Cause";
import type { AiCaller } from "@agent-harness/core/Caller";
import { SessionAction } from "../Access";
import { SessionNotFound } from "../Errors";
import { type Session, SessionMoveKind, SessionState, type SessionTurn, SessionTurnState, TurnActionKind, newSessionTurnAction, sessionTurnResuming, sessionTurnStateSuspended, sessionTurnStateTerminal } from "../records";
import { causeColumns } from "../TurnCause";
import { afterTurnEnded, dropQueue } from "./QueueDrain";
import { closeOpenCalls, sayCanceled } from "./SessionRecovery";
import { type SessionEnv, loadSession } from "./Support";
import { type TurnActor, actorOfCaller } from "./TurnStart";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

export type RequestCancelInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  /** The turn to cancel; the session's turn that has not ended when left out. */
  readonly turnId?: string | null;
  /** Defaults to `canceled`. */
  readonly reason?: string;
  /** Forget what was queued too: the messages are the next things to say, so by default they still run. */
  readonly clearQueue?: boolean;
  /**
   * Who asked, for the cause a turn closed here ends with: a person (`canceled_by_user`), the session's own end
   * (`canceled_by_session`) or the platform (`canceled_by_system`). A running turn's own process ends it as the caller's.
   * Defaults to `user`.
   */
  readonly by?: "user" | "session" | "system";
  /**
   * Who is recorded as having canceled: set by the host from the authenticated caller. Left out, it is the caller when `by` is
   * `user`; a `session` or `system` cancel has no actor (null).
   */
  readonly actor?: TurnActor | null;
};

export type RequestCancelOutput = {
  /** As it is now; null when the session had no turn to cancel. */
  readonly turn: SessionTurn | null;
  /** A pending turn was closed, or a running one was marked: false when there was nothing to do. */
  readonly changed: boolean;
  /** The turn is running and will stop at its process's next check. */
  readonly cancelling: boolean;
};

const CANCELED_BY = {
  user: AiCauseCode.CanceledByUser,
  session: AiCauseCode.CanceledBySession,
  system: AiCauseCode.CanceledBySystem,
} as const;

export async function requestCancel(env: SessionEnv, input: RequestCancelInput): Promise<RequestCancelOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Run });
  const turns = env.uow.turns;
  const reason = input.reason ?? "canceled";
  let turn: SessionTurn | null;
  if (input.turnId !== undefined && input.turnId !== null) {
    turn = await turns.get(input.turnId);
    if (turn === null || turn.sessionId !== session.id) {
      throw new SessionNotFound("turn_not_found", `no turn ${input.turnId} in this session`);
    }
  } else {
    turn = await turns.current(session.id);
  }
  if (turn === null || sessionTurnStateTerminal(turn.state)) {
    return { turn, changed: false, cancelling: false };
  }
  const now = env.clock.now();
  if (input.clearQueue === true) {
    await dropQueue(env, session.id, "the queue was cleared with a cancel");
  }
  const by = input.by ?? "user";
  const actor = input.actor !== undefined ? input.actor : by === "user" ? actorOfCaller(input.caller) : null;
  if (actor !== null && (await env.uow.turnActions.latest(turn.id, TurnActionKind.Cancel)) === null) {
    // before the write whose event reads it; a second cancel finds the row and writes none
    await env.uow.turnActions.append(
      newSessionTurnAction({ sessionId: session.id, turnId: turn.id, kind: TurnActionKind.Cancel, actorId: actor.id, actorKind: actor.kind, reason, at: now }),
    );
  }
  const columns = causeColumns(
    safeCause(() => canceledCause(by, reason, actor?.id ?? null), { where: "session_cancel" }) ?? missingCause("session_cancel"),
    env.screen,
  );
  if (sessionTurnStateSuspended(turn.state) && (await turns.cancelWaiting(turn.id, now, reason, { cause: columns }))) {
    // nobody holds it: closed here, without an agent
    await giveUpWaiting(env, turn, session);
    await afterTurnEnded(env, session.id);
    return { turn, changed: true, cancelling: false };
  }
  if (turn.state === SessionTurnState.Pending && (await turns.cancelPending(turn.id, now, reason, { cause: columns }))) {
    await closedPending(env, turn, session);
    // nobody had begun it: it is over
    return { turn, changed: true, cancelling: false };
  }
  // a worker may have claimed it between the read and the update, or it was answered
  await turns.reload(turn);
  if (turn.state === SessionTurnState.Pending && (await turns.cancelPending(turn.id, now, reason, { cause: columns }))) {
    await closedPending(env, turn, session);
    return { turn, changed: true, cancelling: false };
  }
  if (sessionTurnStateTerminal(turn.state)) {
    return { turn, changed: false, cancelling: false };
  }
  const marked = await turns.markCancel(turn.id, now, reason);
  return { turn, changed: marked, cancelling: true };
}

/** The cause of a turn canceled before a process held it: who asked, and why. */
export function canceledCause(by: "user" | "session" | "system", reason: string, actorId: string | null = null): AiTurnCause {
  const said = reason && reason !== "canceled" ? `The turn was canceled: ${reason}` : null;
  return turnCause(CANCELED_BY[by], said, { source: "session_cancel", detail: { reason, by, actor_id: actorId } });
}

/**
 * A pending turn canceled before any process held it. The feed is told it ended, as a worker tells it of a turn it ran: no
 * worker ever will, and a reader of the feed (a service's tenant stream, and the client that projects it onto its own
 * records) would otherwise never learn the turn is over, and keep its record of it open for good.
 */
async function closedPending(env: SessionEnv, turn: SessionTurn, session: Session): Promise<void> {
  if (sessionTurnResuming(turn)) {
    // answered, and not yet taken up again: its calls are still open (and the feed told there)
    await giveUpWaiting(env, turn, session);
  } else if (env.feed !== null) {
    env.feed.end(turn.id, SessionTurnState.Canceled);
  }
  await afterTurnEnded(env, session.id);
}

/**
 * The turn was canceled while it waited for a person (or was answered and not yet taken up): its open calls are answered
 * with an error, as the sweeper answers a dead turn's, what it waited on is cleared, and the session can take a message
 * again.
 */
async function giveUpWaiting(env: SessionEnv, turn: SessionTurn, session: Session): Promise<void> {
  await closeOpenCalls(env, turn, {
    code: AiErrorCode.Canceled,
    reason: "the turn was canceled while it waited for a person",
    failed: false,
  });
  await sayCanceled(env, turn);
  turn.suspension = {};
  turn.resolutions = [];
  turn.deadlineAt = null;
  turn.resumeState = null;
  turn.suspendedAt = null;
  await env.uow.turns.save(turn);
  await env.uow.sessions.move(session, SessionMoveKind.Resume);
  if (env.feed !== null) {
    env.feed.end(turn.id, SessionTurnState.Canceled);
  }
}
