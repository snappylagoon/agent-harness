import {
  RequestAttemptState,
  RequestAttemptUncertainty,
  SessionTurnState,
  reconcileTerminalRequestAttempt,
  recoverRequestAttempt,
  requestAttempt,
  sessionTurnStateTerminal,
  withRequestAttempt,
} from "../records";
import type { SessionRequest, SessionTurn } from "../records";
import type { SessionEnv } from "./Support";
import { INLINE } from "./TurnTypes";

export type RecoverRequestAttemptsInput = {
  readonly sessionId: string;
  /** True only when the owner of an unresolved reservation is known to be gone. Unset leaves live reservations alone. */
  readonly ownerGone?: ((owner: string) => boolean | Promise<boolean>) | null;
  /** Terminal reconciliation cause; unset derives it from the closed turn (timeout, owner loss or terminal exit). */
  readonly cause?: RequestAttemptUncertainty | null;
};

export type RecoverRequestAttemptsOutput = {
  readonly recovered: readonly string[];
  readonly invalid: readonly string[];
};

type ReconcileOptions = {
  readonly ownerGone?: ((owner: string) => boolean | Promise<boolean>) | null;
  readonly cause?: RequestAttemptUncertainty | null;
};

/** Attempt states the recovery scan can still settle; settled (`uncertain`, `resolved`) and invalid rows stay out of the query. */
const RECOVERABLE_ATTEMPT_STATES: readonly RequestAttemptState[] = [
  RequestAttemptState.Reserved,
  RequestAttemptState.Awaiting,
  RequestAttemptState.Accepted,
  RequestAttemptState.Applied,
];

function terminalCause(turn: SessionTurn, ownerGone: boolean): RequestAttemptUncertainty {
  if (turn.state === SessionTurnState.TimedOut) {
    return RequestAttemptUncertainty.Deadline;
  }
  if (ownerGone && (turn.state === SessionTurnState.Failed || turn.state === SessionTurnState.Canceled)) {
    return RequestAttemptUncertainty.Crash;
  }
  return RequestAttemptUncertainty.TerminalExit;
}

async function reconcileRequests(
  env: SessionEnv,
  requests: readonly SessionRequest[],
  turns: Map<string, SessionTurn | null>,
  options: ReconcileOptions,
): Promise<RecoverRequestAttemptsOutput> {
  const recovered: string[] = [];
  const invalid: string[] = [];
  const ownerGone = options.ownerGone ?? null;
  for (const request of requests) {
    let attempt;
    try {
      attempt = requestAttempt(request);
    } catch {
      invalid.push(request.id);
      continue;
    }
    if (attempt.state === RequestAttemptState.None) {
      continue;
    }
    if (attempt.sessionId !== request.sessionId || attempt.requestId !== request.id) {
      continue;
    }
    let turn = turns.get(attempt.turnId);
    if (turn === undefined) {
      turn = await env.uow.turns.get(attempt.turnId);
      turns.set(attempt.turnId, turn);
    }
    if (turn === null || turn.sessionId !== request.sessionId) {
      continue;
    }
    if (attempt.owner !== (turn.claimedBy ?? INLINE)) {
      continue;
    }
    if (sessionTurnStateTerminal(turn.state)) {
      const cause = options.cause ?? terminalCause(turn, ownerGone !== null && (await ownerGone(attempt.owner)));
      const next = reconcileTerminalRequestAttempt(request, cause);
      if (next.state === attempt.state) {
        continue;
      }
      request.options = withRequestAttempt(request.options, next);
      await env.uow.requests.save(request);
      recovered.push(request.id);
      continue;
    }
    if (ownerGone === null || !(await ownerGone(attempt.owner))) {
      continue;
    }
    const next = recoverRequestAttempt(request);
    if (next.state === attempt.state) {
      continue;
    }
    request.options = withRequestAttempt(request.options, next);
    await env.uow.requests.save(request);
    recovered.push(request.id);
  }
  return { recovered, invalid };
}

/**
 * Reconciles the durable attempts of one session's queued requests without committing.
 * A terminal turn with a matching attempt identity reconciles unresolved input (including accepted input)
 * to Uncertain; a live turn reconciles only with proven owner loss. Committed application is preserved.
 */
export async function reconcileSessionRequestAttempts(
  env: SessionEnv,
  sessionId: string,
  options: ReconcileOptions = {},
): Promise<RecoverRequestAttemptsOutput> {
  return await reconcileRequests(env, await env.uow.requests.queued(sessionId), new Map(), options);
}

/**
 * Reconciles every queued request with a recoverable attempt across sessions, paging by request id without committing.
 * Settled and invalid attempts are excluded by the repository query; stable pages stop live or unrelated candidates
 * from starving older closed turns.
 */
export async function reconcileQueuedRequestAttempts(
  env: SessionEnv,
  options: ReconcileOptions & { readonly limit?: number } = {},
): Promise<RecoverRequestAttemptsOutput> {
  const limit = Math.max(1, Math.trunc(options.limit ?? 100));
  const recovered: string[] = [];
  const invalid: string[] = [];
  const turns = new Map<string, SessionTurn | null>();
  let afterId: string | null = null;
  for (;;) {
    const page = await env.uow.requests.queuedAttempts({
      states: RECOVERABLE_ATTEMPT_STATES,
      afterId,
      limit,
    });
    if (page.length === 0) {
      break;
    }
    const result = await reconcileRequests(env, page, turns, options);
    recovered.push(...result.recovered);
    invalid.push(...result.invalid);
    const last = page[page.length - 1]!;
    afterId = last.id;
    if (page.length < limit) {
      break;
    }
  }
  return { recovered, invalid };
}

/** Reconciles the durable attempts of one session's queued requests and commits the result. */
export async function recoverRequestAttempts(
  env: SessionEnv,
  input: RecoverRequestAttemptsInput,
): Promise<RecoverRequestAttemptsOutput> {
  const result = await reconcileSessionRequestAttempts(env, input.sessionId, {
    ownerGone: input.ownerGone ?? null,
    cause: input.cause ?? null,
  });
  await env.uow.commit();
  return result;
}

/** Reconciles terminal attempts for a turn that has just ended; caller commits its existing transaction. */
export async function reconcileTerminalRequestAttempts(
  env: SessionEnv,
  sessionId: string,
): Promise<RecoverRequestAttemptsOutput> {
  return await reconcileSessionRequestAttempts(env, sessionId);
}
