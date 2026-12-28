
import { isDeepStrictEqual } from "node:util";

import { aiSuspensionAsked, AiExpiredSchema, AiSuspensionSchema } from "@agent-harness/agent/records/Suspension";
import type { AiExpired, AiResolution } from "@agent-harness/agent/records/Suspension";
import type { AiCaller } from "@agent-harness/core/Authoring";
import { AiAnswerInvalid, checkAnswer } from "@agent-harness/core/ask/Answers";
import type { AiAnswer } from "@agent-harness/core/Authoring";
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
  readonly resolutions: readonly AiResolution[];
};

export type ResolveTurnOutput = {
  readonly turn: SessionTurn;
  readonly changed: boolean;
};

function asData(resolutions: readonly AiResolution[]): Record<string, unknown>[] {
  return resolutions.map((resolution) => structuredClone(resolution) as Record<string, unknown>);
}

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
  await env.uow.turns.reload(turn);
  return already(turn, resolutions);
}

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

function checked(turn: SessionTurn, input: ResolveTurnInput, env: SessionEnv): AiResolution[] {
  if (!sessionTurnResuming(turn)) {
    if (sessionTurnStateSuspended(turn.state)) {
      throw new SessionConflict("turn_not_waiting", `turn ${turn.id} has no suspension stored`);
    }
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
  readonly limit?: number;
};

export type ExpireWaitingTurnsOutput = {
  readonly resolved: readonly string[];
};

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
