/**
 * Answering a turn that waits for a person: `resolveTurn`, and `expireWaitingTurns` for the answers nobody gave in time.
 *
 * A turn that needs a person for longer than a process will hold it is suspended: `awaiting_input`, with what it waits on
 * stored on it (`SessionTurn.suspension`) and the session `suspended`. It is answered from anywhere, by anyone the access
 * policy lets run the session, with `resolveTurn`: an `AiAnswer` for each ask (an approval's yes or no, a question's
 * replies), checked against the ask it answers. **Resolving does not run the turn.** It hands the answers over,
 * atomically (one update, `awaiting -> pending`, as `claim` is one), and a worker takes the turn up with `executeTurn`,
 * in any process, exactly as it does a turn that was started and not yet run: the loop goes on from the transcript, once,
 * and never re-runs a call that already ran.
 *
 * - **Two answers race to one winner.** The loser finds the turn no longer waiting: the same answers again are ignored
 *   (`changed: false`), different ones are refused (`already_resolved`).
 * - **An approval is its giver's.** An answer says who gave it; it is the caller, or it says nothing and is made the
 *   caller's. Someone else's name on an answer is refused: the person who resolves is the one on the record.
 * - **A cancel is not a resolution.** Giving a waiting turn up is `requestCancel`, which closes it without needing an agent.
 * - **An expiry is not a person's to give.** `AiExpired` is for a deadline that has passed; `expireWaitingTurns` is the
 *   sweep that gives it, for every waiting turn whose deadline is due, with nobody asking. A question that expired goes
 *   on with the model told; an approval that expired fails the turn, as an unanswered hold always did.
 *
 * Neither commits: the caller does, and then runs the pending turns it was given (a worker, or `executeTurn`).
 */

import { isDeepStrictEqual } from "node:util";

import { aiSuspensionAsked, AiExpiredSchema, AiSuspensionSchema } from "@agent-harness/agent/records/Suspension";
import type { AiExpired, AiResolution } from "@agent-harness/agent/records/Suspension";
import type { AiCaller } from "@agent-harness/core/Caller";
import { AiAnswerInvalid, checkAnswer } from "@agent-harness/core/ask/Answers";
import type { AiAnswer } from "@agent-harness/core/ask/Answers";
import { SessionAction } from "../Access";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import { SessionMoveKind, SessionState, SessionTurnState, sessionTurnResuming, sessionTurnStateSuspended, sessionTurnStateTerminal } from "../records";
import type { SessionTurn } from "../records";
import { loadSession, requireInput, requireIntRange } from "./Support";
import type { SessionEnv } from "./Support";


export type ResolveTurnInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turnId: string;
  /** At least one. */
  readonly resolutions: readonly AiResolution[];
};

export type ResolveTurnOutput = {
  /** `pending`, for a worker to take up (`executeTurn`); as it is, when nothing changed. */
  readonly turn: SessionTurn;
  /** False when the same answers had already been given: nothing was done twice. */
  readonly changed: boolean;
};

function asData(resolutions: readonly AiResolution[]): Record<string, unknown>[] {
  // A plain copy: the JSON column keeps dates as dates, so what is stored reads back as it was given.
  return resolutions.map((resolution) => structuredClone(resolution) as Record<string, unknown>);
}

/** Hand answers to a turn that waits for a person: it becomes `pending`, and the session `active`. Does not commit. */
export async function resolveTurn(env: SessionEnv, input: ResolveTurnInput): Promise<ResolveTurnOutput> {
  requireInput(input.resolutions.length > 0, "resolutions must hold at least one resolution");
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Run });
  const turn = await env.uow.turns.get(input.turnId);
  if (turn === null || turn.sessionId !== session.id) {
    throw new SessionNotFound("turn_not_found", `no turn ${input.turnId} in this session`);
  }
  const resolutions = checked(turn, input, env);
  if (!sessionTurnStateSuspended(turn.state)) {
    return already(turn, resolutions);
  }
  if (await env.uow.turns.resolve(turn.id, asData(resolutions), env.clock.now())) {
    await env.uow.sessions.move(session, SessionMoveKind.Resume);
    return { turn, changed: true };
  }
  // Another answer, a cancel or an expiry got there first.
  await env.uow.turns.reload(turn);
  return already(turn, resolutions);
}

/** What a turn that is no longer waiting says of answers given to it: the same ones again are the same answer. */
function already(turn: SessionTurn, resolutions: readonly AiResolution[]): ResolveTurnOutput {
  if (
    (turn.state === SessionTurnState.Pending || turn.state === SessionTurnState.Running) &&
    isDeepStrictEqual(turn.resolutions, asData(resolutions))
  ) {
    return { turn, changed: false };
  }
  if (sessionTurnStateTerminal(turn.state)) {
    throw new SessionConflict("turn_closed", `turn ${turn.id} has ended (${turn.state}): it waits for no one`);
  }
  throw new SessionConflict("already_resolved", `turn ${turn.id} was answered, differently, or is not waiting`);
}

function isAnswer(resolution: AiResolution): resolution is AiAnswer {
  return !("kind" in resolution);
}

/** The answers as they will be stored: each one for an ask the turn waits on, fitting it, and by the caller. */
function checked(turn: SessionTurn, input: ResolveTurnInput, env: SessionEnv): AiResolution[] {
  if (!sessionTurnResuming(turn)) {
    if (sessionTurnStateSuspended(turn.state)) {
      throw new SessionConflict("turn_not_waiting", `turn ${turn.id} has no suspension stored`);
    }
    // Not waiting: judged by `already`, against what is stored.
    return input.resolutions.map((resolution) => by(resolution, input.caller));
  }
  const suspension = AiSuspensionSchema.parse(turn.suspension);
  const now = env.clock.now();
  const seen = new Map<string, AiResolution>();
  for (const given of input.resolutions) {
    let resolution = given;
    if (!isAnswer(resolution) && resolution.kind === "cancel") {
      throw new SessionRefused("cancel_is_not_a_resolution", "to give a waiting turn up, cancel it");
    }
    if (!isAnswer(resolution) && resolution.kind === "redirect") {
      throw new SessionRefused(
        "redirect_is_a_steer",
        "to change what a waiting turn does, steer it (`steerMessage`)",
      );
    }
    const askId = isAnswer(resolution) ? resolution.askId : (resolution as AiExpired).askId;
    const waiting = aiSuspensionAsked(suspension, askId);
    if (waiting === null) {
      throw new SessionRefused("resolution_not_outstanding", `'${askId}' is not something this turn waits on`);
    }
    if (!isAnswer(resolution)) {
      if (waiting.deadline === null || waiting.deadline.getTime() > now.getTime()) {
        throw new SessionRefused("not_due", `'${askId}' has not reached its deadline`);
      }
    } else {
      resolution = byCaller(resolution, input.caller);
      try {
        checkAnswer(waiting.ask, resolution);
      } catch (error) {
        if (error instanceof AiAnswerInvalid) {
          throw new SessionRefused("invalid_answer", `${askId}: ${error.message}`);
        }
        throw error;
      }
    }
    const prior = seen.get(askId);
    if (prior !== undefined && !isDeepStrictEqual(prior, resolution)) {
      throw new SessionRefused("conflicting_resolutions", `'${askId}' is answered twice, differently`);
    }
    seen.set(askId, resolution);
  }
  return [...seen.values()];
}

/** An answer is by its giver: the caller. One that names someone else is refused; one that names no one is the caller's. */
function byCaller(answer: AiAnswer, caller: AiCaller): AiAnswer {
  if (answer.by === null) {
    return { ...answer, by: caller.id };
  }
  if (answer.by !== caller.id) {
    throw new SessionForbidden(
      "answer_not_by_caller",
      "an answer is given by the person who resolves: it cannot name another",
    );
  }
  return answer;
}

function by(resolution: AiResolution, caller: AiCaller): AiResolution {
  return isAnswer(resolution) ? byCaller(resolution, caller) : resolution;
}

export type ExpireWaitingTurnsInput = {
  /** Turns resolved by one sweep: 1 to 1000; 100 when left out. */
  readonly limit?: number;
};

export type ExpireWaitingTurnsOutput = {
  /** Now `pending`, each with its expiries: a worker takes them up (`executeTurn`). */
  readonly resolved: readonly string[];
};

/**
 * Give the answer nobody gave in time: for every waiting turn with a deadline that has passed, resolve each ask whose own
 * deadline passed as expired. What is not due stays waited on. A turn another unit holds (an answer arriving as it
 * expires) is skipped, and found by the next sweep if it is still due. Does not commit.
 */
export async function expireWaitingTurns(
  env: SessionEnv,
  input: ExpireWaitingTurnsInput = {},
): Promise<ExpireWaitingTurnsOutput> {
  const limit = input.limit ?? 100;
  requireIntRange("limit", limit, 1, 1000);
  const now = env.clock.now();
  const resolved: string[] = [];
  for (const turn of await env.uow.turns.awaitingDue(now, { limit })) {
    const suspension = AiSuspensionSchema.parse(turn.suspension);
    const due: AiExpired[] = suspension.waiting
      .filter((waiting) => waiting.deadline !== null && waiting.deadline.getTime() <= now.getTime())
      .map((waiting) => AiExpiredSchema.parse({ askId: waiting.ask.id }));
    if (due.length === 0 || !(await env.uow.turns.resolve(turn.id, asData(due), now))) {
      continue;
    }
    const session = await env.uow.sessions.get(turn.sessionId);
    if (session !== null) {
      await env.uow.sessions.move(session, SessionMoveKind.Resume);
    }
    resolved.push(turn.id);
  }
  return { resolved };
}
