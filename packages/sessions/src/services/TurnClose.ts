
import { softTimeLimitReached } from "@agent-harness/agent";
import { recordSubAgentResult } from "../SubAgentExecution";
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
import { emitTurnNotification } from "../Hooks";
import { offeringPricesOf, settleTurn } from "../Usage";
import { afterTurnEnded } from "./QueueDrain";
import { reportAssignmentFollowUp, startAgentMessageTurn } from "./AssignmentMessages";
import { reconcileTerminalRequestAttempts } from "./RequestAttemptRecovery";
import { SUBAGENT_SESSION_TYPE, SUBAGENT_TIME_LIMIT_REACHED_LABEL } from "./SessionSubAgents";
import type { SessionEnv } from "./Support";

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

export function lostConnection(env: SessionEnv, error: unknown): boolean {
  return env.uow.lostConnection(error);
}

export function leaseTimeout(env: SessionEnv, error: unknown): boolean {
  return env.uow.leaseTimeout(error);
}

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
    await uow.turns.reload(turn);
    return [turn, null];
  }
  if (await takenOver(env, turnId, holder)) {
    await uow.turns.reload(turn);
    return [turn, null];
  }
  if (turn.metadata["delegate"] !== undefined || turn.snapshot["session_type"] === SUBAGENT_SESSION_TYPE) recordSubAgentResult(turn, response);
  const spend = response.spend;
  const to = response.exhaustedBy === AiBudgetDimension.Seconds ? SessionTurnState.TimedOut : sessionTurnStateOf(response.status);
  if (needsCauseAt(to)) {
    writeCause(turn, response.cause, { where: "turn_runner.close", screen: env.screen });
  } else {
    clearCause(turn);
  }
  writeSpend(turn, spend);
  turn.endedAt = response.endedAt;
  await settleTurn(uow, turn, { spent: spend.usage, at: response.endedAt ?? env.clock.now(), offering: offeringPricesOf(env.client) });
  turn.suspension = {};
  turn.resolutions = [];
  turn.deadlineAt = null;
  turn.resumeState = null;
  turn.suspendedAt = null;
  if (!(await uow.turns.move(turn, { kind: TurnEventKind.End, to }))) {
    await uow.rollback();
    await uow.turns.reload(turn);
    return [turn, null];
  }
  const session = await uow.sessions.get(sessionId);
  if (session === null) {
    throw new Error(`the run is of a session that exists: ${sessionId}`);
  }
  const now = env.clock.now();
  if (
    session.sessionType === SUBAGENT_SESSION_TYPE &&
    response.context !== null &&
    softTimeLimitReached(response.context, response.endedAt ?? now)
  ) {
    session.labels = { ...session.labels, [SUBAGENT_TIME_LIMIT_REACHED_LABEL]: "true" };
  }
  session.updatedAt = now;
  await uow.sessions.save(session);
  await reconcileTerminalRequestAttempts(env, sessionId);
  const nextTurn = await afterTurnEnded(env, sessionId);
  const parentTurnId = await reportAssignmentFollowUp(env, session, turn, response);
  await events.persisted(turn);
  await events.flush();
  await uow.commit();
  emitTurnNotification(env, turn);
  startAgentMessageTurn(env, parentTurnId);
  logTurnEnd(turn);
  return [turn, nextTurn];
}

function writeSpend(turn: SessionTurn, spend: AiAgentResponse["spend"]): void {
  turn.inputTokens = spend.usage.inputTokens + spend.operations.inputTokens;
  turn.outputTokens = spend.usage.outputTokens + spend.operations.outputTokens;
  turn.cacheReadTokens = spend.usage.cacheReadTokens + spend.operations.cacheReadTokens;
  turn.cacheWriteTokens = spend.usage.cacheWriteTokens + spend.operations.cacheWriteTokens;
  turn.stepsCount = spend.steps;
  turn.toolCallsCount = spend.toolCalls;
  turn.durationMs = spend.elapsedMs;
  turn.waitedMs = spend.heldMs;
  turn.costUsd = spend.costUsd;
}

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
  if (turn.metadata["delegate"] !== undefined || turn.snapshot["session_type"] === SUBAGENT_SESSION_TYPE) recordSubAgentResult(turn, response);
  writeSpend(turn, response.spend);
  if (!(await uow.turns.move(turn, { kind: TurnEventKind.Suspend, to: sessionTurnStateOf(response.status) }))) {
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

export async function finishTrace(env: SessionEnv, spanId: string | null, tracer: TraceWriter | null): Promise<void> {
  if (spanId === null) {
    return;
  }
  try {
    const stats = tracer !== null ? await tracer.close() : null;
    const span = await env.uow.traces.get(spanId);
    if (span !== null) {
      if (stats !== null) {
        span.eventCount = stats.events;
        span.sizeBytes = stats.bytes;
      } else if (env.trace !== null && span.eventCount === 0) {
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
    console.warn(`turn ${span.turnId}: the runtime wrote no trace for it (the database applied ${applied})`);
  } else if (last < applied) {
    console.warn(`turn ${span.turnId}: the trace ends at seq ${last} but the database applied ${applied}`);
  } else if (last > applied) {
    console.info(`turn ${span.turnId}: the trace is ahead of the database (seq ${last}, applied ${applied})`);
  }
}
