
import { CANCELED_TEXT } from "@agent-harness/agent/default/nodes/Close";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AiCauseCode, type AiTurnCause, VOCABULARY, exceptionCause, safeCause, turnCause } from "@agent-harness/agent/records/Cause";
import { emitTurnNotification } from "../Hooks";
import { SessionTurnState, type SessionTurn, TurnEventKind, sessionTurnStateTerminal } from "../records";
import type { TraceWriter } from "../Trace";
import { logTurnEnd, writeCause } from "../TurnCause";
import type { TurnEvents } from "../TurnEvents";
import { writeTurnEdges } from "../TurnEdges";
import { offeringPricesOf, settleTurn } from "../Usage";
import type { SessionJournal } from "../Journal";
import { afterTurnEnded } from "./QueueDrain";
import { reconcileTerminalRequestAttempts } from "./RequestAttemptRecovery";
import { cancelCheckpoint } from "./SessionCheckpoints";
import { resolveMemoriesByStatement } from "./SessionMemoryResolution";
import { type SessionEnv, sessionEmbeddingOf } from "./Support";
import { closeOpenCalls } from "./TurnCalls";
import { CONNECTION_LOST, DATABASE_BUSY } from "./TurnTypes";
import { endFeed, finishTrace, leaseTimeout, lostConnection } from "./TurnClose";

export class StoppedIterating extends Error {
  constructor() {
    super("the consumer stopped iterating the turn");
    this.name = "StoppedIterating";
  }
}

function isCancellation(error: unknown): boolean {
  return error instanceof StoppedIterating || (error instanceof Error && error.name === "AbortError");
}

export type Failure = {
  readonly turnId: string;
  readonly journal: SessionJournal | null;
  readonly events: TurnEvents;
  readonly holder: string | null;
  readonly spanId: string | null;
  readonly tracer: TraceWriter | null;
};

export async function failed(env: SessionEnv, error: unknown, about: Failure): Promise<void> {
  if (about.journal !== null) {
    await about.journal.stopHeartbeat();
    // Write what the turn had buffered before it is closed. A failed journal has already rolled its batch back.
    await about.journal.flush().catch((flushError: unknown) => console.warn(`the journal of turn ${about.turnId} could not flush before the turn closed`, flushError));
  }
  if (env.wakeups !== null) {
    env.wakeups.release(about.turnId);
  }
  await abandon(env, about.turnId, error, about.events, about.holder);
  endFeed(env, about.turnId, await stateOf(env, about.turnId, error));
  await endEdges(env, about.turnId);
  await finishTrace(env, about.spanId, about.tracer);
}

export async function endEdges(env: SessionEnv, turnId: string): Promise<void> {
  try {
    const turn = await env.uow.turns.get(turnId);
    if (turn !== null && sessionTurnStateTerminal(turn.state)) {
      await writeTurnEdges(env.uow, { turnId, sessionId: turn.sessionId, tenant: turn.tenant }, sessionEmbeddingOf(env)?.model ?? null);
    }
    await env.uow.commit();
    if (turn !== null && sessionEmbeddingOf(env) === null) {
      await resolveMemoriesByStatement(env, { tenant: turn.tenant });
      await env.uow.commit();
    }
  } catch (error) {
    console.warn(`the edges of turn ${turnId} could not be written`, error);
    try {
      await env.uow.rollback();
    } catch (inner) {
      console.warn(`turn ${turnId}: the edges' rollback failed`, inner);
    }
  }
}

async function stateOf(env: SessionEnv, turnId: string, error: unknown): Promise<string> {
  let held: SessionTurnState | null = null;
  try {
    held = await env.uow.turns.stateOf(turnId);
  } catch {
    held = null;
  }
  if (held !== null) {
    return held;
  }
  return isCancellation(error) ? SessionTurnState.Canceled : SessionTurnState.Failed;
}

async function abandon(
  env: SessionEnv,
  turnId: string,
  error: unknown,
  events: TurnEvents,
  holder: string | null,
): Promise<void> {
  try {
    await env.uow.rollback();
    const turn = await env.uow.turns.get(turnId);
    if (turn !== null) {
      await env.uow.turns.reload(turn);
    }
    if (turn !== null && holder !== null && turn.claimedBy !== null && turn.claimedBy !== holder) {
      console.warn(`turn ${turnId} was taken over by ${turn.claimedBy}: ${holder} leaves it as it is`);
      return;
    }
    if (turn !== null && !sessionTurnStateTerminal(turn.state)) {
      const cancelled = isCancellation(error);
      const to = cancelled ? SessionTurnState.Canceled : SessionTurnState.Failed;
      const cause = safeCause(() => abandonedCause(env, turn, error, cancelled), { where: "turn_runner.abandon" });
      writeCause(turn, cause, { where: "turn_runner.abandon", screen: env.screen });
      await closeOpenCalls(env, turn, {
        code: cancelled ? AiErrorCode.Canceled : AiErrorCode.Failed,
        reason: cause?.message || CANCELED_TEXT,
        failed: !cancelled,
      });
      turn.endedAt = env.clock.now();
      await settleTurn(env.uow, turn, { spent: null, at: turn.endedAt, offering: offeringPricesOf(env.client) });
      if (!(await env.uow.turns.move(turn, { kind: TurnEventKind.End, to }))) {
        await env.uow.rollback();
        return;
      }
      await reconcileTerminalRequestAttempts(env, turn.sessionId);
      await afterTurnEnded(env, turn.sessionId);
      await events.persisted(turn);
      await events.flush();
      await env.uow.commit();
      emitTurnNotification(env, turn);
      cancelCheckpoint(turn.sessionId, turn.originTimelineId);
      logTurnEnd(turn);
    }
  } catch (inner) {
    console.error(`could not close turn ${turnId} after ${error instanceof Error ? error.name : typeof error}`, inner);
  }
}

export function abandonedCause(env: SessionEnv, turn: SessionTurn, error: unknown, cancelled: boolean): AiTurnCause {
  const carried = (error as { turnCause?: AiTurnCause } | null)?.turnCause;
  if (carried !== undefined && carried !== null && typeof carried === "object" && "code" in carried) {
    return carried;
  }
  if (leaseTimeout(env, error)) {
    return turnCause(AiCauseCode.DatabaseBusy, DATABASE_BUSY, { source: "turn_runner.abandon" });
  }
  if (lostConnection(env, error)) {
    return turnCause(AiCauseCode.ConnectionLost, CONNECTION_LOST, { source: "turn_runner.abandon" });
  }
  if (cancelled) {
    if (turn.cancelRequestedAt !== null) {
      return turnCause(
        AiCauseCode.CanceledByUser,
        turn.cancelReason ? `The turn was canceled: ${turn.cancelReason}` : null,
        { source: "turn_runner.abandon", detail: { reason: turn.cancelReason } },
      );
    }
    return turnCause(AiCauseCode.CanceledBySystem, null, {
      source: "turn_runner.abandon",
      detail: { exception: error instanceof Error ? error.name : typeof error },
    });
  }
  const code = (error as { code?: unknown } | null)?.code;
  const text = error instanceof Error ? error.message : String(error);
  if (typeof code === "string" && VOCABULARY.has(code)) {
    return turnCause(code, text.slice(0, 2000) || null, {
      source: "turn_runner.abandon",
      detail: { exception: error instanceof Error ? error.name : typeof error },
    });
  }
  return exceptionCause(error, { where: "turn_runner.abandon", message: text.slice(0, 2000) || null });
}
