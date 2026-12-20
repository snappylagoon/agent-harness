/** The end of a turn that finished: close its row once, or suspend it for a person (`TurnRunner.ts` re-exports `lostConnection`). */

import type { AiAgentResponse } from "@agent-harness/agent/Response";
import { type AiSuspension } from "@agent-harness/agent/records/Suspension";
import { AiBudgetDimension } from "@agent-harness/agent/records/Context";
import {
  SessionMoveKind,
  SessionState,
  type SessionTurn,
  type SessionTurnTrace,
  SessionTurnState,
  TurnEventKind,
  sessionTurnStateHeld,
  sessionTurnStateOf,
} from "../records";
import { type TraceWriter, readTrace } from "../Trace";
import { clearCause, logTurnEnd, needsCauseAt, writeCause } from "../TurnCause";
import type { TurnEvents } from "../TurnEvents";
import { offeringPricesOf, settleTurn } from "../Usage";
import { afterTurnEnded } from "./QueueDrain";
import type { SessionEnv } from "./Support";

/** Whether another worker took the turn over while this run held it: then its end is the other's to write. */
async function takenOver(env: SessionEnv, turnId: string, holder: string | null): Promise<boolean> {
  if (holder === null) {
    return false;
  }
  const now = await env.uow.turns.holderOf(turnId);
  if (now !== null && now !== holder) {
    console.warn(`turn ${turnId} was taken over by ${now} while ${holder} ran it: this run leaves it`);
    return true;
  }
  return false;
}

/** Whether `error` is the unit's database connection going away (a unit of work that cannot tell: never). */
export function lostConnection(env: SessionEnv, error: unknown): boolean {
  return env.uow.lostConnection(error);
}

/**
 * `close`, and once more on a new connection when the unit's went away while the turn ran or as it closed: the answer is in
 * hand, so the turn ends with it now, not when the sweep takes the silent turn over minutes later.
 */
export async function closeOnceMore(
  env: SessionEnv,
  sessionId: string,
  turnId: string,
  response: AiAgentResponse,
  events: TurnEvents,
  holder: string | null,
): Promise<readonly [SessionTurn, SessionTurn | null]> {
  try {
    return await close(env, sessionId, turnId, response, events, holder);
  } catch (error) {
    if (!lostConnection(env, error)) {
      throw error;
    }
    console.warn(`turn ${turnId}: the database connection went away as it closed; closing it on a new one`);
    await env.uow.rollback();
    return await close(env, sessionId, turnId, response, events, holder);
  }
}

/**
 * Write the turn's end from the run's return value: its state, what it spent, and when it ended. In the same transaction the
 * queue makes the next turn, if anything waits for it: the second of the pair, `pending`.
 */
export async function close(
  env: SessionEnv,
  sessionId: string,
  turnId: string,
  response: AiAgentResponse,
  events: TurnEvents,
  holder: string | null,
): Promise<readonly [SessionTurn, SessionTurn | null]> {
  const uow = env.uow;
  const turn = await uow.turns.get(turnId);
  if (turn === null) {
    throw new Error(`the run is of a turn that exists: ${turnId}`);
  }
  const held = await uow.turns.stateOf(turnId);
  if (held !== null && !sessionTurnStateHeld(held)) {
    // a sweeper closed this turn while it ran: its word stands, and is not overwritten
    await uow.turns.reload(turn);
    return [turn, null];
  }
  if (await takenOver(env, turnId, holder)) {
    await uow.turns.reload(turn);
    return [turn, null];
  }
  const spend = response.spend;
  // the wall clock running out is told apart from a spent budget of steps or tokens
  const to = response.exhaustedBy === AiBudgetDimension.Seconds ? SessionTurnState.TimedOut : sessionTurnStateOf(response.status);
  if (needsCauseAt(to)) {
    // every end that did not complete says why, on the row the close writes anyway
    writeCause(turn, response.cause, { where: "turn_runner.close", screen: env.screen });
  } else {
    // a resumed turn that completed: whatever an earlier run said is over
    clearCause(turn);
  }
  writeSpend(turn, spend);
  turn.endedAt = response.endedAt;
  // cost from its messages
  await settleTurn(uow, turn, { spent: spend.usage, at: response.endedAt ?? env.clock.now(), offering: offeringPricesOf(env.client) });
  // what a wait left on it is over
  turn.suspension = {};
  turn.resolutions = [];
  turn.deadlineAt = null;
  turn.resumeState = null;
  turn.suspendedAt = null;
  if (!(await uow.turns.move(turn, { kind: TurnEventKind.End, to }))) {
    // a writer closed or cancelled it between the check and this write: its word stands, and what was written here is dropped
    await uow.rollback();
    await uow.turns.reload(turn);
    return [turn, null];
  }
  const session = await uow.sessions.get(sessionId);
  if (session === null) {
    throw new Error(`the run is of a session that exists: ${sessionId}`);
  }
  session.updatedAt = env.clock.now();
  await uow.sessions.save(session);
  // what was said meanwhile, in order
  const nextTurn = await afterTurnEnded(env, sessionId);
  await events.persisted(turn);
  // the whole trace is stored before the turn is said to have ended
  await events.flush();
  await uow.commit();
  logTurnEnd(turn);
  return [turn, nextTurn];
}

/** What the turn has used, from the run's spend: cumulative over every run of a turn that waited. */
function writeSpend(turn: SessionTurn, spend: AiAgentResponse["spend"]): void {
  turn.inputTokens = spend.usage.inputTokens;
  turn.outputTokens = spend.usage.outputTokens;
  turn.cacheReadTokens = spend.usage.cacheReadTokens;
  turn.cacheWriteTokens = spend.usage.cacheWriteTokens;
  turn.stepsCount = spend.steps;
  turn.toolCallsCount = spend.toolCalls;
  turn.durationMs = spend.elapsedMs;
  turn.waitedMs = spend.heldMs;
  turn.costUsd = spend.costUsd;
}

/**
 * Write that the turn waits for a person: `awaiting_input`, what it waits on (the suspension, whole), the first deadline,
 * and what it has spent so far; the session is `suspended`. The turn is not closed: its open calls stay open in the
 * transcript.
 */
export async function suspend(
  env: SessionEnv,
  sessionId: string,
  turnId: string,
  response: AiAgentResponse,
  events: TurnEvents,
  holder: string | null,
): Promise<SessionTurn> {
  const uow = env.uow;
  const turn = await uow.turns.get(turnId);
  if (turn === null) {
    throw new Error(`the run is of a turn that exists: ${turnId}`);
  }
  const held = await uow.turns.stateOf(turnId);
  if (held !== null && !sessionTurnStateHeld(held)) {
    // closed while it ran (a sweeper, a cancel): that stands
    await uow.turns.reload(turn);
    return turn;
  }
  if (await takenOver(env, turnId, holder)) {
    await uow.turns.reload(turn);
    return turn;
  }
  const suspension = response.suspension;
  if (suspension === null) {
    throw new Error("a suspended response carries its suspension");
  }
  turn.resolutions = [];
  turn.resumeState = suspension.node;
  turn.suspendedAt = suspension.since;
  turn.deadlineAt = firstDeadline(suspension);
  turn.suspension = { ...suspension, seq: events.seq };
  writeSpend(turn, response.spend);
  if (!(await uow.turns.move(turn, { kind: TurnEventKind.Suspend, to: sessionTurnStateOf(response.status) }))) {
    // closed or cancelled meanwhile: that stands
    await uow.rollback();
    await uow.turns.reload(turn);
    return turn;
  }
  const session = await uow.sessions.get(sessionId);
  if (session === null) {
    throw new Error(`the run is of a session that exists: ${sessionId}`);
  }
  const from = session.state;
  if (await uow.sessions.move(session, SessionMoveKind.Suspend)) {
    await events.stateChanged(from, SessionState.Suspended);
  }
  // the turn's last number, by either layer: the run that takes it up numbers on from here
  turn.suspension = { ...suspension, seq: events.seq };
  await uow.turns.save(turn);
  await events.flush();
  await uow.commit();
  return turn;
}

function firstDeadline(suspension: AiSuspension): Date | null {
  const due = suspension.waiting.map((waiting) => waiting.deadline).filter((deadline): deadline is Date => deadline !== null);
  return due.length === 0 ? null : new Date(Math.min(...due.map((deadline) => deadline.getTime())));
}

export function endFeed(env: SessionEnv, turnId: string, state: string): void {
  if (env.feed !== null) {
    env.feed.end(turnId, state);
  }
}

/**
 * Flush what is left of the trace and close its span in the manifest. Best effort: a trace is never why a turn fails.
 */
export async function finishTrace(env: SessionEnv, spanId: string | null, tracer: TraceWriter | null): Promise<void> {
  if (spanId === null) {
    return;
  }
  try {
    // none: the runtime wrote it, and said how much
    const stats = tracer !== null ? await tracer.close() : null;
    // re-read: a rollback expired what was loaded
    const span = await env.uow.traces.get(spanId);
    if (span !== null) {
      if (stats !== null) {
        span.eventCount = stats.events;
        span.sizeBytes = stats.bytes;
      } else if (env.trace !== null && span.eventCount === 0) {
        // no release said what the runtime wrote: look
        await reconcileSpan(env, span);
      }
      span.endedAt = env.clock.now();
      await env.uow.traces.save(span);
      await env.uow.commit();
    }
  } catch (error) {
    console.warn(`could not close the trace span ${spanId}`, error);
  }
}

/**
 * The runtime's object, read back, against what the database applied: a turn whose connection died has a trace in the trace store and
 * rows here that were written at different moments. The span takes what the store holds; a database ahead of the store is said (the
 * runtime lost its tail), and the store ahead of the database is the runtime's events the worker never got. No object at all is
 * said apart: that runtime keeps no trace (no store configured), which no crash explains.
 */
async function reconcileSpan(env: SessionEnv, span: SessionTurnTrace): Promise<void> {
  if (env.trace === null) {
    return;
  }
  let events = 0;
  let size = 0;
  let last = 0;
  let applied = 0;
  try {
    for await (const line of readTrace(env.trace.store, span.blobRef)) {
      events += 1;
      last = Math.max(last, Number(line.e["seq"] ?? 0));
    }
    for (const key of await env.trace.store.list(span.blobRef)) {
      size += (await env.trace.store.size(key)) ?? 0;
    }
    applied = await env.uow.events.last(span.turnId);
  } catch (error) {
    console.warn(`turn ${span.turnId}: its trace could not be checked against the database`, error);
    return;
  }
  span.eventCount = events;
  span.sizeBytes = size;
  if (events === 0 && applied > 0) {
    // not a lost tail: nothing at all, a runtime with no trace store (or one that refused all)
    console.warn(`turn ${span.turnId}: the runtime wrote no trace for it (the database applied ${applied})`);
  } else if (last < applied) {
    console.warn(`turn ${span.turnId}: the trace ends at seq ${last} but the database applied ${applied}`);
  } else if (last > applied) {
    console.info(`turn ${span.turnId}: the trace is ahead of the database (seq ${last}, applied ${applied})`);
  }
}
