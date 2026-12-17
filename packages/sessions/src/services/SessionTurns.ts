/**
 * A turn started now and executed later: `startTurn` and `executeTurn`.
 *
 * `generate` asks a question and holds the request open until the answer is there. A **run** does not: it is created, and a
 * background task, a schedule or a worker executes it, in another unit of work and possibly another process. These are the
 * two halves of `generate`, apart:
 *
 *     const turn = await startTurn(env, { caller: me, sessionId, message: "Why did checkout fail?" });
 *     await env.uow.commit();                  // the turn is `pending`: it holds its place and guards the session
 *
 *     // elsewhere: a task, a worker, another process, with a unit of work of its own
 *     const output = await executeTurn(env, { turnId: turn.turn.id, worker: "worker-3" });
 *
 * `startTurn` does what `generate` does before the loop: the session must be open and have no turn running or waiting, its
 * limits must not be reached, and its history must be whole (`hydrate`); a refusal writes nothing. What the turn was asked is
 * stored on it (`TurnRequest`), so `executeTurn` needs nothing but the turn's id. **It does not commit**: the caller does, like
 * every service that is not `generate`, and until then no worker can see the turn.
 *
 * `executeTurn` **claims** the turn first, in one atomic update from `pending` to `running`: two workers that both try, at
 * the same moment or later, give one run and one `turn_not_pending`. It then runs exactly as `generate` does, from the turns
 * before this one, and streams the same events (`SessionRun`). It is a worker's call, not a person's: it does not check an
 * owner, because what it executes was checked when the turn was started. A turn that is never claimed stays `pending`: it
 * waits, and no sweeper touches it (`recoverStaleTurns` closes running turns that stopped beating, which a pending turn never
 * started doing).
 *
 * `executeNextTurn` is the worker's loop: it claims the pending turn of an open session that has waited longest (`claimNext`),
 * skipping one another worker is claiming at that moment, and runs it the same way; its output is `null` when nothing is
 * pending. A worker that restarts finds the turns it never took still `pending`, and takes them. `metadata` keeps a worker to
 * its own kind of turn (the ones started with those pairs), so a turn that a caller starts and then executes itself is never
 * taken from it in between.
 */

import type { AiAgentConfig } from "@agent-harness/agent/records/AgentConfig";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import type { AiCaller } from "@agent-harness/core/Caller";
import type { AiMessage } from "@agent-harness/core/Messages";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { type Session, SessionState, type SessionTimeline, type SessionTurn } from "../records";
import type { AgentSpec } from "../Spec";
import { type ISessionRun, SessionRun } from "./Run";
import { type SessionEnv, loadSession, requireState, timelineOf } from "./Support";
import { SessionDelegateRunner } from "./SessionSubAgents";
import { actorOfCaller } from "./TurnStart";
import { createTurn, executeClaimed, isTurnResult, newTurnRequest } from "./TurnRunner";
import type { DelegateRunnerFactory } from "./TurnRunner";
import type { TurnResult } from "./TurnRunner";

export type StartTurnInput = {
  /** Whom the turn is for: the owner, and the one an approval is asked of. */
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly message: string | AiMessage;
  /** The branch to continue; the session's active one when left out. */
  readonly timelineId?: string | null;
  readonly settings?: AiAgentConfig | null;
  readonly instructions?: string | null;
  readonly stream?: boolean;
  readonly metadata?: Readonly<Record<string, string>>;
  /**
   * The client's id for this turn (its job, its record), unique in the session's tenant: a start that names one the tenant
   * already has returns that turn instead of making a second, so a client may retry a start it lost the answer to.
   */
  readonly externalRef?: string | null;
  /** The client's agent for this turn, stored on its request (`Spec.ts`): run by `SpecAgentSource`, wherever it executes. */
  readonly agent?: AgentSpec | null;
  /** The client's trace: the turn's spans join it. */
  readonly traceparent?: string | null;
  /** The client's own record (its inputs): stored, never read. */
  readonly clientData?: Readonly<Record<string, unknown>>;
};

export type StartTurnOutput = {
  readonly session: Session;
  readonly timeline: SessionTimeline;
  /** `pending`; not committed until the caller commits. */
  readonly turn: SessionTurn;
};

export async function startTurn(env: SessionEnv, input: StartTurnInput): Promise<StartTurnOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
  const timeline = await timelineOf(env, session, input.timelineId);
  if (input.externalRef !== undefined && input.externalRef !== null) {
    const seen = await env.uow.turns.byExternalRef(session.tenant, input.externalRef);
    if (seen !== null) {
      if (seen.sessionId !== session.id) {
        throw new SessionConflict(
          "external_ref_taken",
          `${JSON.stringify(input.externalRef)} names a turn of another session of this tenant`,
        );
      }
      return { session, timeline, turn: seen };
    }
  }
  const request = newTurnRequest({
    caller: input.caller,
    message: input.message,
    settings: input.settings ?? null,
    instructions: input.instructions ?? null,
    stream: input.stream ?? true,
    metadata: { ...(input.metadata ?? {}) },
    agent: input.agent ?? null,
    traceparent: input.traceparent ?? null,
    clientData: { ...(input.clientData ?? {}) },
  });
  const turn = await createTurn(env, session, timeline, request, { externalRef: input.externalRef ?? null, starter: actorOfCaller(input.caller) });
  return { session, timeline, turn };
}

export type ExecuteTurnInput = {
  readonly turnId: string;
  /** Who is executing it: kept on the turn as `claimedBy`. Defaults to `worker`. */
  readonly worker?: string;
};

export type ExecuteTurnOutput = {
  readonly session: Session;
  readonly timeline: SessionTimeline;
  /** Closed: its state, tokens, steps and cost are from the run. */
  readonly turn: SessionTurn;
  readonly response: AiAgentResponse;
  /** The `pending` turn the queue made when this one ended. */
  readonly nextTurn: SessionTurn | null;
};

/** Claim a pending turn and run it. Nothing happens until the result is awaited or iterated. */
export function executeTurn(env: SessionEnv, input: ExecuteTurnInput): SessionRun<ExecuteTurnOutput> {
  async function* drive(run: SessionRun<ExecuteTurnOutput>): AsyncGenerator<unknown, void, undefined> {
    const turn = await env.uow.turns.get(input.turnId);
    if (turn === null) {
      throw new SessionNotFound("turn_not_found", `no turn ${input.turnId}`);
    }
    const [session, timeline] = await sessionAndTimeline(env, turn);
    requireState(session, [SessionState.Active], "execute a turn");
    if (!(await env.uow.turns.claim(turn.id, input.worker ?? "worker", env.clock.now()))) {
      throw new SessionConflict("turn_not_pending", `turn ${turn.id} is not waiting: it was claimed, or it has ended`);
    }
    yield* runClaimed(env, session, timeline, turn, run);
  }
  return new SessionRun<ExecuteTurnOutput>(drive);
}

export type ExecuteNextTurnInput = {
  /** Who is executing it: kept on the turn as `claimedBy`. Defaults to `worker`. */
  readonly worker?: string;
  /** Only turns whose metadata holds every pair; empty: any turn. */
  readonly metadata?: Readonly<Record<string, string>>;
};

/**
 * Claim the pending turn that has waited longest, of any open session, and run it as `executeTurn` does; the output is
 * `null` when no turn is pending. A worker's loop: workers that ask at once each get a different turn, and none waits on
 * another's claim. Nothing happens until the result is awaited or iterated.
 */
export function executeNextTurn(env: SessionEnv, input: ExecuteNextTurnInput = {}): SessionRun<ExecuteTurnOutput | null> {
  async function* drive(run: SessionRun<ExecuteTurnOutput | null>): AsyncGenerator<unknown, void, undefined> {
    if (env.agents === null) {
      // before the claim, so a worker that cannot run a turn takes none
      throw new SessionRefused("no_agent_source", "this environment has no agent source: nothing can run a turn");
    }
    const turn = await env.uow.turns.claimNext(input.worker ?? "worker", env.clock.now(), {
      metadata: input.metadata ?? {},
    });
    if (turn === null) {
      yield null;
      return;
    }
    const [session, timeline] = await sessionAndTimeline(env, turn);
    yield* runClaimed(env, session, timeline, turn, run);
  }
  return new SessionRun<ExecuteTurnOutput | null>(drive);
}

export async function sessionAndTimeline(
  env: SessionEnv,
  turn: SessionTurn,
): Promise<readonly [Session, SessionTimeline]> {
  const session = await env.uow.sessions.get(turn.sessionId);
  if (session === null) {
    throw new SessionNotFound("session_not_found", `turn ${turn.id} belongs to no session`);
  }
  if (env.agents === null) {
    throw new SessionRefused("no_agent_source", "this environment has no agent source: nothing can run a turn");
  }
  const timeline = await env.uow.timelines.get(turn.originTimelineId);
  if (timeline === null) {
    throw new SessionNotFound("timeline_not_found", `the timeline of turn ${turn.id} is gone`);
  }
  return [session, timeline];
}

/** Run a turn already claimed: the loop's events, then an `ExecuteTurnOutput`. */
export async function* runClaimed(
  env: SessionEnv,
  session: Session,
  timeline: SessionTimeline,
  turn: SessionTurn,
  run: ISessionRun,
): AsyncGenerator<unknown, void, undefined> {
  let result: TurnResult | null = null;
  for await (const item of executeClaimed(env, session, timeline, turn, { run, delegates: delegatesOf })) {
    if (isTurnResult(item)) {
      result = item;
    } else {
      yield item;
    }
  }
  if (result === null) {
    throw new Error("the loop ended with the turn's result");
  }
  yield {
    session,
    timeline,
    turn: result.turn,
    response: result.response,
    nextTurn: result.nextTurn,
  } satisfies ExecuteTurnOutput;
}

/** What runs a turn's delegates: a child session of the turn, whose turns are started and executed by this module. */
export const delegatesOf: DelegateRunnerFactory = (env, sessionId, turnId, explicit, permissions) =>
  new SessionDelegateRunner(env, { startTurn, executeTurn }, sessionId, turnId, explicit, permissions);
