/** A turn that did not finish: closed `failed` or `canceled`, its edges, trace and feed told (`TurnRunner.ts` re-exports `abandonedCause`). */

import { AiCauseCode, type AiTurnCause, VOCABULARY, exceptionCause, safeCause, turnCause } from "@agent-harness/agent/records/Cause";
import { SessionTurnState, type SessionTurn, TurnEventKind, sessionTurnStateTerminal } from "../records";
import type { TraceWriter } from "../Trace";
import { logTurnEnd, writeCause } from "../TurnCause";
import type { TurnEvents } from "../TurnEvents";
import { writeTurnEdges } from "../TurnEdges";
import { offeringPricesOf, settleTurn } from "../Usage";
import type { SessionJournal } from "../Journal";
import { afterTurnEnded } from "./QueueDrain";
import { resolveMemoriesByStatement } from "./SessionMemoryResolution";
import { type SessionEnv, sessionEmbeddingOf } from "./Support";
import { CONNECTION_LOST } from "./TurnTypes";
import { endFeed, finishTrace, lostConnection } from "./TurnClose";

/** The marker `executeClaimed`'s `finally` uses for a consumer that stopped iterating: the Python `GeneratorExit`. */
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

/** The turn did not finish: stop the beat, close the turn `failed` (or `canceled`), finish its trace and tell the feed. */
export async function failed(env: SessionEnv, error: unknown, about: Failure): Promise<void> {
  if (about.journal !== null) {
    await about.journal.stopHeartbeat();
  }
  if (env.wakeups !== null) {
    env.wakeups.release(about.turnId);
  }
  // its end is in the trace before it is committed
  await abandon(env, about.turnId, error, about.events, about.holder);
  await endEdges(env, about.turnId);
  await finishTrace(env, about.spanId, about.tracer);
  endFeed(env, about.turnId, await stateOf(env, about.turnId, error));
}

/**
 * The turn's edges at its end (`TurnEdges.ts`): its last edge, and its first when the journal did not get to write it (a turn
 * that ended before its first message). Best effort, like the rest of what is written about the record: a failure is logged
 * and the turn stays as it ended.
 */
export async function endEdges(env: SessionEnv, turnId: string): Promise<void> {
  try {
    const turn = await env.uow.turns.get(turnId);
    if (turn !== null && sessionTurnStateTerminal(turn.state)) {
      await writeTurnEdges(env.uow, { turnId, sessionId: turn.sessionId, tenant: turn.tenant }, sessionEmbeddingOf(env)?.model ?? null);
    }
    await env.uow.commit();
    if (turn !== null && sessionEmbeddingOf(env) === null) {
      // no embedder: the turn's facts cluster by statement (idempotent; with an embedder the drain resolves them)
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

/** What a turn that did not finish ended as, for the readers of its feed. */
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

/**
 * Close a turn that did not finish: `canceled` for a cancellation, `failed` for anything else. Best effort, because
 * whatever broke the turn (a database that went away) may break this too: a turn left `running` is the sweeper's.
 */
async function abandon(
  env: SessionEnv,
  turnId: string,
  error: unknown,
  events: TurnEvents,
  holder: string | null,
): Promise<void> {
  try {
    // whatever the failed event half-wrote
    await env.uow.rollback();
    const turn = await env.uow.turns.get(turnId);
    if (turn !== null) {
      // what the database holds now: another worker may have taken it over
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
      turn.endedAt = env.clock.now();
      // what its messages cost, so far
      await settleTurn(env.uow, turn, { spent: null, at: turn.endedAt, offering: offeringPricesOf(env.client) });
      if (!(await env.uow.turns.move(turn, { kind: TurnEventKind.End, to }))) {
        // it is not held any more (a sweeper closed it, or it waits for a person): that stands
        await env.uow.rollback();
        return;
      }
      // what was said meanwhile is still the next thing to say
      await afterTurnEnded(env, turn.sessionId);
      await events.persisted(turn);
      await events.flush();
      await env.uow.commit();
      logTurnEnd(turn);
    }
  } catch (inner) {
    console.error(`could not close turn ${turnId} after ${error instanceof Error ? error.name : typeof error}`, inner);
  }
}

/**
 * Why a turn that threw ended: what the error carries (`turnCause`: a lost runtime, a refused placement, a missing
 * runtime), the database connection that went away, a cancel (asked for, or the process's own), else the unexpected
 * exception, as `internal_error` with its class in the detail. A class name is never the code.
 */
export function abandonedCause(env: SessionEnv, turn: SessionTurn, error: unknown, cancelled: boolean): AiTurnCause {
  const carried = (error as { turnCause?: AiTurnCause } | null)?.turnCause;
  if (carried !== undefined && carried !== null && typeof carried === "object" && "code" in carried) {
    return carried;
  }
  if (lostConnection(env, error)) {
    // in words, not the driver's: nothing of the turn is half-written
    return turnCause(AiCauseCode.ConnectionLost, CONNECTION_LOST, { source: "turn_runner.abandon" });
  }
  if (cancelled) {
    if (turn.cancelRequestedAt !== null) {
      // a cancel was asked for: it stands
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
  // an error that names a code of the vocabulary (`NoRuntime`'s `no_runtime`)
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
