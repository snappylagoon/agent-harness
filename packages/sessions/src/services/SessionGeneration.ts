
import type { AiAgentConfig, AiAgentResponse } from "@agent-harness/agent";
import type { AiCaller } from "@agent-harness/core/Authoring";
import type { AiMessage } from "@agent-harness/core/Authoring";
import { SessionAction } from "../Access";
import type { Session, SessionTimeline, SessionTurn } from "../records";
import { SessionRun } from "./Run";
import { type SessionEnv, loadSession, timelineOf } from "./Support";
import { assignmentsOf } from "./SessionTurns";
import { type TurnResult, isTurnResult, runTurn } from "./TurnRunner";

export type GenerateInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly message: string | AiMessage;
  readonly timelineId?: string | null;
  readonly settings?: AiAgentConfig | null;
  readonly instructions?: string | null;
  readonly stream?: boolean;
  readonly metadata?: Readonly<Record<string, string>>;
};

export type GenerateOutput = {
  readonly session: Session;
  readonly timeline: SessionTimeline;
  readonly turn: SessionTurn;
  readonly response: AiAgentResponse;
  readonly nextTurn: SessionTurn | null;
};

export function generate(env: SessionEnv, input: GenerateInput): SessionRun<GenerateOutput> {
  async function* drive(run: SessionRun<GenerateOutput>): AsyncGenerator<unknown, void, undefined> {
    const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
    const timeline = await timelineOf(env, session, input.timelineId);
    let result: TurnResult | null = null;
    for await (const item of runTurn(env, session, timeline, input.message, {
      caller: input.caller,
      run,
      delegates: assignmentsOf,
      settings: input.settings ?? null,
      instructions: input.instructions ?? null,
      stream: input.stream ?? true,
      metadata: input.metadata ?? {},
    })) {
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
    } satisfies GenerateOutput;
  }
  return new SessionRun<GenerateOutput>(drive);
}
