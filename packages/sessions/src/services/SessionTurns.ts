
import type { AiAgentConfig } from "@agent-harness/agent/records/AgentConfig";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import type { AiCaller } from "@agent-harness/core/Authoring";
import type { AiMessage } from "@agent-harness/core/Authoring";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { ASSIGNED_BY_CALL, DELEGATED_BY_CALL, type Session, SessionState, type SessionTimeline, type SessionTurn } from "../records";
import type { AgentSpec } from "../Spec";
import { type ISessionRun, SessionRun } from "./Run";
import { type SessionEnv, loadSession, requireState, timelineOf } from "./Support";
import { SessionAssignmentRunner } from "./SessionSubAgents";
import { actorOfCaller } from "./TurnStart";
import { createTurn, executeClaimed, isTurnResult, newTurnRequest } from "./TurnRunner";
import type { AssignmentRunnerFactory } from "./TurnRunner";
import type { TurnResult } from "./TurnRunner";

export type StartTurnInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly message: string | AiMessage;
  readonly timelineId?: string | null;
  readonly settings?: AiAgentConfig | null;
  readonly instructions?: string | null;
  readonly stream?: boolean;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly externalRef?: string | null;
  readonly agent?: AgentSpec | null;
  readonly traceparent?: string | null;
  readonly clientData?: Readonly<Record<string, unknown>>;
};

export type StartTurnOutput = {
  readonly session: Session;
  readonly timeline: SessionTimeline;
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
  readonly worker?: string;
  /** Called once, when the claimed turn emits its first item: the boot of the turn is over. */
  readonly onStarted?: () => void;
};

export type ExecuteTurnOutput = {
  readonly session: Session;
  readonly timeline: SessionTimeline;
  readonly turn: SessionTurn;
  readonly response: AiAgentResponse;
  readonly nextTurn: SessionTurn | null;
};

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
    let started = false;
    for await (const item of runClaimed(env, session, timeline, turn, run)) {
      if (!started) {
        started = true;
        input.onStarted?.();
      }
      yield item;
    }
  }
  return new SessionRun<ExecuteTurnOutput>(drive);
}

export type ExecuteNextTurnInput = {
  readonly worker?: string;
  readonly metadata?: Readonly<Record<string, string>>;
};

export function executeNextTurn(env: SessionEnv, input: ExecuteNextTurnInput = {}): SessionRun<ExecuteTurnOutput | null> {
  async function* drive(run: SessionRun<ExecuteTurnOutput | null>): AsyncGenerator<unknown, void, undefined> {
    if (env.agents === null) {
      throw new SessionRefused("no_agent_source", "this environment has no agent source: nothing can run a turn");
    }
    const turn = await env.uow.turns.claimNext(input.worker ?? "worker", env.clock.now(), {
      metadata: input.metadata ?? {},
      skipMetadataKeys: [ASSIGNED_BY_CALL, DELEGATED_BY_CALL],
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

export async function* runClaimed(
  env: SessionEnv,
  session: Session,
  timeline: SessionTimeline,
  turn: SessionTurn,
  run: ISessionRun,
): AsyncGenerator<unknown, void, undefined> {
  let result: TurnResult | null = null;
  for await (const item of executeClaimed(env, session, timeline, turn, { run, delegates: assignmentsOf })) {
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

export const assignmentsOf: AssignmentRunnerFactory = (env, sessionId, turnId, explicit, permissions) =>
  new SessionAssignmentRunner(env, { startTurn, executeTurn }, sessionId, turnId, explicit, permissions);

export { assignmentsOf as delegatesOf };
