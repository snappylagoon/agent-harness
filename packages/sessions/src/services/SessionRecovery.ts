
import { CANCELED_TEXT } from "@agent-harness/agent/default/nodes/Close";
import { AiCauseCode, turnCause } from "@agent-harness/agent/records/Cause";
import { AiRole, aiMessageFromText, newId } from "@agent-harness/core";
import { isCodingRequest } from "../Coding";
import { emitTurnNotification } from "../Hooks";
import { type SessionTurn, SessionTurnState, sessionMessageOf, sessionTurnStateHeld, TurnEventKind } from "../records";
import {
  reconcileQueuedRequestAttempts,
  recoverRequestAttempts,
  type RecoverRequestAttemptsOutput,
} from "./RequestAttemptRecovery";
export type { RecoverRequestAttemptsInput, RecoverRequestAttemptsOutput } from "./RequestAttemptRecovery";
export { recoverRequestAttempts } from "./RequestAttemptRecovery";
import { logTurnEnd, writeCause } from "../TurnCause";
import { CONTINUE_MAX_AGE_SECONDS, continueCutShortTurn } from "./RestartContinuation";
import { sweepPersisted } from "../TurnEvents";
import { afterTurnEnded } from "./QueueDrain";
import { writeTurnEdges } from "../TurnEdges";
import { expireApprovals } from "./SessionApprovals";
import { recoverLostJobs } from "./SessionJobs";
import { sessionEmbeddingOf, type SessionEnv } from "./Support";
import { closeOpenCalls } from "./TurnCalls";
import { INLINE } from "./TurnRunner";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";


export type RecoverStaleTurnsInput = {
  readonly idleForSeconds?: number;
  readonly limit?: number;
  readonly workerGone?: ((workerId: string) => boolean | Promise<boolean>) | null;
  /** Continue a running turn whose worker is known to be gone (a restart), with a prompt saying it was cut short. */
  readonly continueCutShort?: boolean;
  /** Narrows the continuation to workers that are provably dead (not merely reported gone by a caller's `workerGone`). Default: any gone worker. */
  readonly continueWorkerGone?: (workerId: string) => boolean;
  /** A turn whose last sign of life is older than this is closed but not continued. Default `CONTINUE_MAX_AGE_SECONDS`. */
  readonly continueMaxAgeSeconds?: number;
};

export type TimeOutTurnInput = {
  readonly turnId: string;
  readonly reason: string;
  readonly source?: string;
  readonly detail?: Readonly<Record<string, unknown>>;
};

export type RecoverStaleTurnsOutput = {
  readonly recovered: readonly string[];
  /** The turns started to continue recovered ones, by the turn they continue. */
  readonly continued: Readonly<Record<string, string>>;
  readonly closedCalls: number;
  readonly lostJobs: readonly string[];
  readonly approvals: { readonly expired: readonly string[]; readonly canceled: readonly string[] };
  readonly requestAttempts: RecoverRequestAttemptsOutput;
};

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
  const continued: Record<string, string> = {};
  let closedCalls = 0;
  const gone = new Set<string>();
  const requestAttempts: { readonly recovered: string[]; readonly invalid: string[] } = { recovered: [], invalid: [] };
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
    const before = { state: turn.state, cancelRequestedAt: turn.cancelRequestedAt };
    const workerKnownGone = workerGone !== null && turn.claimedBy !== null && turn.claimedBy !== INLINE && (await workerGone(turn.claimedBy));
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
    const deadOwner = async (owner: string): Promise<boolean> =>
      owner === turn.claimedBy || gone.has(owner) || (input.workerGone ? await input.workerGone(owner) : false);
    const attempts = await recoverRequestAttempts(env, { sessionId: turn.sessionId, ownerGone: deadOwner });
    requestAttempts.recovered.push(...attempts.recovered);
    requestAttempts.invalid.push(...attempts.invalid);
    const sign = turn.lastEventAt ?? turn.startedAt;
    const fresh = sign !== null && now.getTime() - sign.getTime() <= (input.continueMaxAgeSeconds ?? CONTINUE_MAX_AGE_SECONDS) * 1000;
    const provable = turn.claimedBy !== null && (input.continueWorkerGone === undefined || input.continueWorkerGone(turn.claimedBy));
    if (input.continueCutShort === true && workerKnownGone && provable && fresh && to === SessionTurnState.Failed) {
      const next = await continueCutShortTurn(env, turn, before);
      if (next !== null) continued[turn.id] = next;
    }
  }
  try {
    const attempts = await reconcileQueuedRequestAttempts(env, {
      ownerGone: input.workerGone ?? null,
      limit: input.limit ?? 100,
    });
    requestAttempts.recovered.push(...attempts.recovered);
    requestAttempts.invalid.push(...attempts.invalid);
    await env.uow.commit();
  } catch (error) {
    console.warn("the sweep of queued request attempts failed", error);
    await env.uow.rollback();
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
  return { recovered, continued, closedCalls, lostJobs, approvals, requestAttempts };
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
  await recoverRequestAttempts(env, { sessionId: turn.sessionId });
  console.warn(`turn ${turn.id} was ended as timed out by its host`);
  logTurnEnd(turn);
  return true;
}
