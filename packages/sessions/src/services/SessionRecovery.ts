/**
 * Recovering a turn whose process is gone: `recoverStaleTurns`.
 *
 * A turn is written as `running` before the loop starts, and that row is what stops a second message on the session. If the
 * process dies mid-turn, nothing closes it, and the session would refuse every later message for ever. A running turn beats
 * (`SessionJournal.heartbeat`, and every committed event): this closes the ones that have not for `idleFor`.
 *
 * Closing a turn is more than flipping its state. The loop may have died after the model asked for a tool and before the tool
 * answered, and a history with a call nobody answered is one a provider refuses. So each call left open gets the same error
 * result the loop's own closing step gives a cancelled turn (an error `tool` message, and the call moves to `failed`), and
 * then the next message continues from a history that is whole.
 *
 * Whatever schedules this (a task in the API, a cron) decides how often. `idleFor` must be longer than the longest a turn may
 * be silent, which the heartbeat bounds: the beat is every `SessionEnv.heartbeatSeconds`, so a few times that is safe. Two
 * sweepers at once are safe: each takes the rows it locks, and skips the ones the other has.
 *
 * Deviation: a Python `timedelta` is a number of seconds (`idleForSeconds`).
 */

import { CANCELED_TEXT } from "@agent-harness/agent/default/nodes/Close";
import { AiCauseCode, turnCause } from "@agent-harness/agent/records/Cause";
import { AiToolClosedSchema, stepMessage } from "@agent-harness/agent/records/Messages";
import { newId } from "@agent-harness/core/Ids";
import {
  AiMessageSchema,
  AiRole,
  AiToolResultSchema,
  aiMessageFromText,
  aiMessageToolResults,
  aiMessageToolUses,
} from "@agent-harness/core/Messages";
import { AiToolCallState, aiToolCallMoved, aiToolCallStateTerminal } from "@agent-harness/agent/tools/Call";
import { AiToolErrorKind } from "@agent-harness/agent/tools/Contract";
import { isCodingRequest } from "../Coding";
import { type SessionTurn, SessionTurnState, sessionMessageOf, sessionToolCallApply, sessionTurnStateHeld, TurnEventKind } from "../records";
import { logTurnEnd, writeCause } from "../TurnCause";
import { sweepPersisted } from "../TurnEvents";
import { afterTurnEnded } from "./QueueDrain";
import { writeTurnEdges } from "../TurnEdges";
import { expireApprovals } from "./SessionApprovals";
import { recoverLostJobs } from "./SessionJobs";
import { sessionEmbeddingOf, type SessionEnv } from "./Support";
import { INLINE } from "./TurnRunner";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

export const ABANDONED = "abandoned";
const REASON = "the turn's process stopped before this call finished";

export type RecoverStaleTurnsInput = {
  /** No sign of life for this long, in seconds (300 when left out). */
  readonly idleForSeconds?: number;
  /** Turns closed by one sweep: 1 to 1000 (100 when left out). */
  readonly limit?: number;
  /**
   * Whether a worker is gone, for the jobs it ran (`recoverLostJobs`). The workers of the turns this sweep closes are gone
   * too (their `claimedBy`, but for an inline run); left out, only those.
   */
  readonly workerGone?: ((workerId: string) => boolean | Promise<boolean>) | null;
};

export type TimeOutTurnInput = {
  readonly turnId: string;
  readonly reason: string;
  /** Who ended it, for its cause (`worker.watchdog`); `host.deadline` when left out. */
  readonly source?: string;
  /** The allowance and the grace, for its cause. */
  readonly detail?: Readonly<Record<string, unknown>>;
};

export type RecoverStaleTurnsOutput = {
  /** The turns this sweep closed. */
  readonly recovered: readonly string[];
  /** Tool calls left open in them, answered with an error. */
  readonly closedCalls: number;
  /** The background jobs of workers that are gone, marked `lost` and delivered. */
  readonly lostJobs: readonly string[];
  /** The stored approvals past their `expiresAt` (`expired`) and those of turns that ended (`canceled`): `expireApprovals`. */
  readonly approvals: { readonly expired: readonly string[]; readonly canceled: readonly string[] };
};

/**
 * The tool uses of the turn that nothing answered, in call order: read from the transcript, as the loop's closing step does,
 * because a process that died right after `generate` left `tool_use` blocks no row announced.
 */
async function openToolUseIds(env: SessionEnv, turn: SessionTurn): Promise<string[]> {
  const answered = new Set<string>();
  const asked: string[] = [];
  for (const stored of await env.uow.messages.ofTurns([turn.id])) {
    asked.push(...aiMessageToolUses(stored.message).map((use) => use.toolUseId));
    for (const result of aiMessageToolResults(stored.message)) {
      answered.add(result.toolUseId);
    }
  }
  return asked.filter((toolUseId) => !answered.has(toolUseId));
}

/**
 * Answer every call of the turn that nothing answered, with an error result (`reason`), so the history is whole and a
 * provider takes it again. Used for a turn whose process is gone (`failed`) and for one given up while it waited (not the
 * executor's fault). The number of calls closed; writes no state of the turn.
 */
export async function closeOpenCalls(
  env: SessionEnv,
  turn: SessionTurn,
  options: { readonly code?: string; readonly reason?: string; readonly failed?: boolean } = {},
): Promise<number> {
  const code = options.code ?? ABANDONED;
  const reason = options.reason ?? REASON;
  const failed = options.failed ?? true;
  const openIds = await openToolUseIds(env, turn);
  if (openIds.length === 0) {
    return 0;
  }
  const now = env.clock.now();
  const closingId = newId();
  const error = { kind: AiToolErrorKind.Transport, code, message: reason, retryable: false };
  const rows = new Map((await env.uow.toolCalls.ofTurn(turn.id)).map((row) => [row.toolUseId, row]));
  const results = [];
  for (const toolUseId of openIds) {
    const result = AiToolResultSchema.parse({ toolUseId, output: reason, isError: true });
    results.push(result);
    const row = rows.get(toolUseId);
    if (row !== undefined && !aiToolCallStateTerminal(row.state)) {
      sessionToolCallApply(
        row,
        aiToolCallMoved(row.call, AiToolCallState.Failed, {
          error,
          result,
          resultMessageId: closingId,
          resolvedAt: now,
        }),
      );
      await env.uow.toolCalls.save(row);
    }
  }
  const sequence = await env.uow.messages.count(turn.id);
  const closing = AiMessageSchema.parse({ id: closingId, role: AiRole.TOOL, content: results });
  await env.uow.messages.append(sessionMessageOf(turn.id, sequence, closing));
  const records = stepMessage(
    openIds.map((toolUseId) => AiToolClosedSchema.parse({ toolUseId, reason, failed })),
    { id: newId() },
  );
  await env.uow.messages.append(sessionMessageOf(turn.id, sequence + 1, records));
  return openIds.length;
}

/**
 * The assistant message a canceled turn ends with (`CANCELED_TEXT`), for a turn closed here and not by the loop's closer: the
 * person finds the turn closed in words, and the next turn's model sees that the request was not carried out.
 */
export async function sayCanceled(env: SessionEnv, turn: SessionTurn): Promise<void> {
  const sequence = await env.uow.messages.count(turn.id);
  const said = aiMessageFromText(AiRole.ASSISTANT, CANCELED_TEXT, { id: newId() });
  await env.uow.messages.append(sessionMessageOf(turn.id, sequence, said));
}

/**
 * Close the running turns that have shown no sign of life for `idleFor` as `failed` (`abandoned`), each with its open tool
 * calls answered, and commit after each, so a sweep that is interrupted keeps what it closed.
 */
export async function recoverStaleTurns(
  env: SessionEnv,
  input: RecoverStaleTurnsInput = {},
): Promise<RecoverStaleTurnsOutput> {
  const idleForSeconds = input.idleForSeconds ?? 300;
  const now = env.clock.now();
  const recovered: string[] = [];
  let closedCalls = 0;
  const gone = new Set<string>();
  for (const turn of await env.uow.turns.stale(new Date(now.getTime() - idleForSeconds * 1000), {
    limit: input.limit ?? 100,
  })) {
    // its last sign of life as this sweep read it: a beat that lands after it makes the turn not stale
    const seenAt = turn.lastEventAt;
    const calls = await closeOpenCalls(env, turn);
    let cause;
    let to: SessionTurnState;
    if (turn.cancelRequestedAt !== null) {
      // it was being cancelled, and its process is gone: the cancel stands
      await sayCanceled(env, turn);
      to = SessionTurnState.Canceled;
      cause = turnCause(
        AiCauseCode.CanceledByUser,
        turn.cancelReason ? `The turn was canceled: ${turn.cancelReason}` : null,
        { source: "sweep", detail: { reason: turn.cancelReason, closed_by: "sweep" } },
      );
    } else {
      to = SessionTurnState.Failed;
      // a coding turn is never run again, so a lost one is not abandoned: it is lost (`TURN_LOST`)
      const code = isCodingRequest(turn.request) ? AiCauseCode.TurnLost : AiCauseCode.WorkerLost;
      cause = turnCause(
        code,
        `No sign of life for ${idleForSeconds} seconds: the process running this turn is gone. Ask again.`,
        {
          source: "sweep",
          detail: {
            idle_for_seconds: idleForSeconds,
            last_event_at: turn.lastEventAt !== null ? turn.lastEventAt.toISOString() : null,
          },
        },
      );
    }
    writeCause(turn, cause, { where: "session_recovery.sweep", screen: env.screen });
    if (!(await closed(env, turn, to, now, { lastEventAt: seenAt }))) {
      // the lock stale() took did not outlive the first commit of this loop, so each turn is decided by its own conditional
      // update: a turn that beat, was closed or was resumed since it was read is left to the one that holds it
      console.warn(`turn ${turn.id} is not stale any more: the sweep leaves it`);
      continue;
    }
    closedCalls += calls;
    recovered.push(turn.id);
    console.warn(`turn ${turn.id} was abandoned and closed`);
    logTurnEnd(turn);
    if (turn.claimedBy !== null && turn.claimedBy !== INLINE) {
      gone.add(turn.claimedBy);
    }
  }
  let lostJobs: readonly string[] = [];
  try {
    // the jobs of a worker that is gone are lost, and say so to their conversation
    const swept = await recoverLostJobs(env, {
      workerGone: async (workerId) => gone.has(workerId) || (input.workerGone ? await input.workerGone(workerId) : false),
    });
    lostJobs = swept.lost;
  } catch (error) {
    console.warn("the sweep of lost jobs failed", error);
    await env.uow.rollback();
  }
  let approvals: RecoverStaleTurnsOutput["approvals"] = { expired: [], canceled: [] };
  try {
    // an approval nobody answered in time, or one whose turn is gone, stops waiting
    approvals = await expireApprovals(env, { now: env.clock.now() });
  } catch (error) {
    console.warn("the sweep of stored approvals failed", error);
    await env.uow.rollback();
  }
  return { recovered, closedCalls, lostJobs, approvals };
}

/** The end of a turn closed from outside its process: when it ended, the queue drained, its trace spans ended. */
async function closed(
  env: SessionEnv,
  turn: SessionTurn,
  to: SessionTurnState,
  now: Date,
  guard: { readonly lastEventAt?: Date | null } = {},
): Promise<boolean> {
  turn.endedAt = now;
  if (!(await env.uow.turns.move(turn, { kind: TurnEventKind.End, to }, guard))) {
    // lost: nothing of this close is written (its answered calls, its messages)
    await env.uow.rollback();
    await env.uow.turns.reload(turn);
    return false;
  }
  // the person's messages do not stay behind a dead turn
  await afterTurnEnded(env, turn.sessionId);
  const session = await env.uow.sessions.get(turn.sessionId);
  for (const span of await env.uow.traces.ofTurn(turn.id)) {
    if (span.endedAt === null) {
      if (env.trace !== null && session !== null) {
        // its end, in a part of the sweeper's own
        await sweepPersisted(env.trace, session, turn, span, { now });
      }
      // the writer is gone: what it flushed is what there is
      span.endedAt = now;
      await env.uow.traces.save(span);
    }
  }
  await env.uow.commit();
  await writeEdgesOfClosed(env, turn);
  return true;
}

/**
 * The edges of a turn closed from outside (its last edge: the turn's own end never wrote it). Best effort, as at a turn's own end:
 * a failure is logged and the turn keeps its first edge only.
 */
async function writeEdgesOfClosed(env: SessionEnv, turn: SessionTurn): Promise<void> {
  try {
    await writeTurnEdges(env.uow, { turnId: turn.id, sessionId: turn.sessionId, tenant: turn.tenant }, sessionEmbeddingOf(env)?.model ?? null);
    await env.uow.commit();
  } catch (error) {
    console.warn(`the edges of turn ${turn.id} could not be written`, error);
    try {
      await env.uow.rollback();
    } catch (inner) {
      console.warn(`turn ${turn.id}: the edges' rollback failed`, inner);
    }
  }
}

/**
 * End a turn that ran past its allowance as `timed_out` (a host's wall clock backing up the loop's own), with its open calls
 * answered, whatever its process is doing: false when it is not held (it ended, or waits for a person).
 */
export async function timeOutTurn(env: SessionEnv, input: TimeOutTurnInput): Promise<boolean> {
  const turn = await env.uow.turns.get(input.turnId);
  if (turn === null || !sessionTurnStateHeld(turn.state)) {
    return false;
  }
  await closeOpenCalls(env, turn, { code: AiErrorCode.TimedOut, reason: input.reason });
  const cause = turnCause(
    AiCauseCode.BudgetSeconds,
    `Out of time: ${input.reason}. Raise max_seconds, or ask for less at once.`,
    { source: input.source ?? "host.deadline", detail: { dimension: "seconds", ...input.detail } },
  );
  writeCause(turn, cause, { where: "session_recovery.time_out", screen: env.screen });
  if (!(await closed(env, turn, SessionTurnState.TimedOut, env.clock.now()))) {
    return false;
  }
  console.warn(`turn ${turn.id} was ended as timed out by its host`);
  logTurnEnd(turn);
  return true;
}
