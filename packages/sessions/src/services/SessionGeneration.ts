/**
 * Generation: `generate`: the next turn of a session, run on its active timeline (or the one named).
 *
 * One input, one output, and **it streams**: awaited it returns the output once the turn has ended; iterated it yields every
 * `AiAgentEvent` as the loop emits it and then the output (`SessionRun`). The turn is the caller's own session's, and a
 * session takes one turn at a time (`turn_in_flight`).
 *
 *     const output = await generate(env, { caller: me, sessionId, message: "Why did checkout fail?" });
 *     for await (const item of generate(env, input)) { ... }     // events, then the GenerateOutput
 *
 * The unit of work in `env` is held for the whole turn and committed by the journal as the loop goes: do not share it.
 */

import type { AiAgentConfig } from "@agent-harness/agent/records/AgentConfig";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import type { AiCaller } from "@agent-harness/core/Caller";
import type { AiMessage } from "@agent-harness/core/Messages";
import { SessionAction } from "../Access";
import type { Session, SessionTimeline, SessionTurn } from "../records";
import { SessionRun } from "./Run";
import { type SessionEnv, loadSession, timelineOf } from "./Support";
import { delegatesOf } from "./SessionTurns";
import { type TurnResult, isTurnResult, runTurn } from "./TurnRunner";

export type GenerateInput = {
  /** Whom the turn is for: the owner, and the one an approval is asked of. */
  readonly caller: AiCaller;
  readonly sessionId: string;
  /** The user's message; a string becomes one text part. */
  readonly message: string | AiMessage;
  /** The branch to continue; the session's active one when left out. */
  readonly timelineId?: string | null;
  /** A sparse override for this turn, over the session's effective settings. */
  readonly settings?: AiAgentConfig | null;
  /** Replaces the agent's for this turn. */
  readonly instructions?: string | null;
  /** Whether the model streams; the events flow either way. */
  readonly stream?: boolean;
  readonly metadata?: Readonly<Record<string, string>>;
};

export type GenerateOutput = {
  readonly session: Session;
  readonly timeline: SessionTimeline;
  /** Closed: its state, tokens, steps and cost are from the run. */
  readonly turn: SessionTurn;
  /** The loop's own result: the answer, the output messages, why it ended. */
  readonly response: AiAgentResponse;
  /** The `pending` turn the queue made when this one ended. */
  readonly nextTurn: SessionTurn | null;
};

/** The next turn. Nothing happens until the result is awaited or iterated. */
export function generate(env: SessionEnv, input: GenerateInput): SessionRun<GenerateOutput> {
  async function* drive(run: SessionRun<GenerateOutput>): AsyncGenerator<unknown, void, undefined> {
    const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
    const timeline = await timelineOf(env, session, input.timelineId);
    let result: TurnResult | null = null;
    for await (const item of runTurn(env, session, timeline, input.message, {
      caller: input.caller,
      run,
      delegates: delegatesOf,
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
