
import { AiCauseCode, type AiTurnCause, missingCause, safeCause, turnCause } from "@agent-harness/agent/records/Cause";
import type { AiCaller } from "@agent-harness/core/Authoring";
import { SessionAction } from "../Access";
import { SessionNotFound } from "../Errors";
import { emitTurnNotification } from "../Hooks";
import { type Session, SessionMoveKind, SessionState, type SessionTurn, SessionTurnState, TurnActionKind, newSessionTurnAction, sessionTurnResuming, sessionTurnStateSuspended, sessionTurnStateTerminal } from "../records";
import { causeColumns } from "../TurnCause";
import { afterTurnEnded, dropQueue } from "./QueueDrain";
import { reconcileTerminalRequestAttempts } from "./RequestAttemptRecovery";
import { sayCanceled } from "./SessionRecovery";
import { closeOpenCalls } from "./TurnCalls";
import { type SessionEnv, loadSession, wakeTurnAfterCommit } from "./Support";
import { type TurnActor, actorOfCaller } from "./TurnStart";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

export type RequestCancelInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turnId?: string | null;
  readonly reason?: string;
  readonly clearQueue?: boolean;
  readonly by?: "user" | "session" | "system";
  readonly actor?: TurnActor | null;
};

export type RequestCancelOutput = {
  readonly turn: SessionTurn | null;
  readonly changed: boolean;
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
    await env.uow.turnActions.append(
      newSessionTurnAction({ sessionId: session.id, turnId: turn.id, kind: TurnActionKind.Cancel, actorId: actor.id, actorKind: actor.kind, reason, at: now }),
    );
  }
  const columns = causeColumns(
    safeCause(() => canceledCause(by, reason, actor?.id ?? null), { where: "session_cancel" }) ?? missingCause("session_cancel"),
    env.screen,
  );
  if (sessionTurnStateSuspended(turn.state) && (await turns.cancelWaiting(turn.id, now, reason, { cause: columns }))) {
    await giveUpWaiting(env, turn, session);
    await reconcileTerminalRequestAttempts(env, session.id);
    await afterTurnEnded(env, session.id);
    return { turn, changed: true, cancelling: false };
  }
  if (turn.state === SessionTurnState.Pending && (await turns.cancelPending(turn.id, now, reason, { cause: columns }))) {
    await closedPending(env, turn, session);
    return { turn, changed: true, cancelling: false };
  }
  await turns.reload(turn);
  if (turn.state === SessionTurnState.Pending && (await turns.cancelPending(turn.id, now, reason, { cause: columns }))) {
    await closedPending(env, turn, session);
    return { turn, changed: true, cancelling: false };
  }
  if (sessionTurnStateTerminal(turn.state)) {
    return { turn, changed: false, cancelling: false };
  }
  const marked = await turns.markCancel(turn.id, now, reason);
  if (marked) {
    wakeTurnAfterCommit(env, turn.id);
  }
  return { turn, changed: marked, cancelling: true };
}

export function canceledCause(by: "user" | "session" | "system", reason: string, actorId: string | null = null): AiTurnCause {
  const said = reason && reason !== "canceled" ? `The turn was canceled: ${reason}` : null;
  return turnCause(CANCELED_BY[by], said, { source: "session_cancel", detail: { reason, by, actor_id: actorId } });
}

function notifyCanceledAfterCommit(env: SessionEnv, turn: SessionTurn): void {
  const fire = () => emitTurnNotification(env, { ...turn, state: SessionTurnState.Canceled });
  if (env.uow.afterCommit === undefined) fire();
  else env.uow.afterCommit(fire);
}

async function closedPending(env: SessionEnv, turn: SessionTurn, session: Session): Promise<void> {
  if (sessionTurnResuming(turn)) {
    await giveUpWaiting(env, turn, session);
  } else {
    if (env.feed !== null) {
      env.feed.end(turn.id, SessionTurnState.Canceled);
    }
    notifyCanceledAfterCommit(env, turn);
  }
  await reconcileTerminalRequestAttempts(env, session.id);
  await afterTurnEnded(env, session.id);
}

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
  notifyCanceledAfterCommit(env, turn);
}
