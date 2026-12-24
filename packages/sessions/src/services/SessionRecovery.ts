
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
import { emitTurnNotification } from "../Hooks";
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
  readonly idleForSeconds?: number;
  readonly limit?: number;
  readonly workerGone?: ((workerId: string) => boolean | Promise<boolean>) | null;
};

export type TimeOutTurnInput = {
  readonly turnId: string;
  readonly reason: string;
  readonly source?: string;
  readonly detail?: Readonly<Record<string, unknown>>;
};

export type RecoverStaleTurnsOutput = {
  readonly recovered: readonly string[];
  readonly closedCalls: number;
  readonly lostJobs: readonly string[];
  readonly approvals: { readonly expired: readonly string[]; readonly canceled: readonly string[] };
};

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

export async function sayCanceled(env: SessionEnv, turn: SessionTurn): Promise<void> {
  const sequence = await env.uow.messages.count(turn.id);
  const said = aiMessageFromText(AiRole.ASSISTANT, CANCELED_TEXT, { id: newId() });
  await env.uow.messages.append(sessionMessageOf(turn.id, sequence, said));
}

export async function recoverStaleTurns(
  env: SessionEnv,
  input: RecoverStaleTurnsInput = {},
): Promise<RecoverStaleTurnsOutput> {
  const idleForSeconds = input.idleForSeconds ?? 300;
  const now = env.clock.now();
  const recovered: string[] = [];
  let closedCalls = 0;
  const gone = new Set<string>();
  const quietBefore = new Date(now.getTime() - idleForSeconds * 1000);
  const workerGone = input.workerGone ?? null;
  // A turn is abandoned when it has been quiet for `idleForSeconds`, or at once when the worker that holds it is known to be gone: a stop
  // asked for it only sets a mark that the worker's own poll reads, and a dead worker never reads it.
  const candidates = await env.uow.turns.stale(workerGone === null ? quietBefore : new Date(now.getTime() + 1), { limit: input.limit ?? 100 });
  for (const turn of candidates) {
    const lastSign = turn.lastEventAt ?? turn.startedAt;
    const quiet = lastSign === null || lastSign < quietBefore;
    if (!quiet && !(workerGone !== null && turn.claimedBy !== null && turn.claimedBy !== INLINE && (await workerGone(turn.claimedBy)))) {
      continue;
    }
    const seenAt = turn.lastEventAt;
    const calls = await closeOpenCalls(env, turn);
    let cause;
    let to: SessionTurnState;
    if (turn.cancelRequestedAt !== null) {
      await sayCanceled(env, turn);
      to = SessionTurnState.Canceled;
      cause = turnCause(
        AiCauseCode.CanceledByUser,
        turn.cancelReason ? `The turn was canceled: ${turn.cancelReason}` : null,
        { source: "sweep", detail: { reason: turn.cancelReason, closed_by: "sweep" } },
      );
    } else {
      to = SessionTurnState.Failed;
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
    approvals = await expireApprovals(env, { now: env.clock.now() });
  } catch (error) {
    console.warn("the sweep of stored approvals failed", error);
    await env.uow.rollback();
  }
  return { recovered, closedCalls, lostJobs, approvals };
}

async function closed(
  env: SessionEnv,
  turn: SessionTurn,
  to: SessionTurnState,
  now: Date,
  guard: { readonly lastEventAt?: Date | null } = {},
): Promise<boolean> {
  turn.endedAt = now;
  if (!(await env.uow.turns.move(turn, { kind: TurnEventKind.End, to }, guard))) {
    await env.uow.rollback();
    await env.uow.turns.reload(turn);
    return false;
  }
  await afterTurnEnded(env, turn.sessionId);
  const session = await env.uow.sessions.get(turn.sessionId);
  for (const span of await env.uow.traces.ofTurn(turn.id)) {
    if (span.endedAt === null) {
      if (env.trace !== null && session !== null) {
        await sweepPersisted(env.trace, session, turn, span, { now });
      }
      span.endedAt = now;
      await env.uow.traces.save(span);
    }
  }
  await env.uow.commit();
  emitTurnNotification(env, turn);
  await writeEdgesOfClosed(env, turn);
  return true;
}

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
