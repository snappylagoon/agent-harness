/**
 * Answering a turn again: `regenerate` and (in `SessionEdit.ts`) `editAndRegenerate`, two thin exports over one
 * `answerAgain`. Neither overwrites the first answer.
 *
 * The turn's user message (copied, or the one supplied when editing) goes onto a new timeline that shares everything before
 * the turn (a branch copies membership, never turns) and the loop answers it afresh. Both answers then hang off one parent,
 * on sibling timelines, and the new one becomes the session's active branch. One input, one output, and it streams, like
 * `generate`.
 *
 *     const run = regenerate(env, { caller: me, sessionId, turnId });
 *     const output = await run;                                  // or: for await (const item of run)
 */

import type { AiAgentConfig, AiAgentResponse } from "@agent-harness/agent";
import type { AiCaller } from "@agent-harness/core/Caller";
import { TextSourceKind } from "@agent-harness/core";
import { AiMessageSchema, AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { SessionAction } from "../Access";
import { expandCommandMessage } from "../Commands";
import { SessionNotFound, SessionRefused } from "../Errors";
import { BranchReason, type Session, type SessionTimeline, type SessionTurn } from "../records";
import { SessionRun } from "./Run";
import { branchIn } from "./SessionBranching";
import { type SessionEnv, loadSession, timelineOf } from "./Support";
import { delegatesOf } from "./SessionTurns";
import { type TurnResult, createTurn, ensureCanRun, isTurnResult, newTurnRequest, runTurn } from "./TurnRunner";

export type AnswerAgainInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  /** The turn whose user message is answered again. */
  readonly turnId: string;
  /** The user message to answer instead (an edit); left out, the turn's own is copied (a regenerate). */
  readonly message?: string | AiMessage;
  /** The branch the turn is on; the session's active one when left out. */
  readonly timelineId?: string | null;
  readonly settings?: AiAgentConfig | null;
  readonly instructions?: string | null;
  readonly stream?: boolean;
  readonly metadata?: Readonly<Record<string, string>>;
};

export type AnswerAgainOutput = {
  /** Its active timeline is now the new one. */
  readonly session: Session;
  /** The new branch, a sibling of the one the turn is on. */
  readonly timeline: SessionTimeline;
  /** The new answer's turn. */
  readonly turn: SessionTurn;
  readonly response: AiAgentResponse;
  /** The last turn the two branches share; null when they share nothing. */
  readonly branchedFromTurnId: string | null;
};

export type RegenerateInput = Omit<AnswerAgainInput, "message">;
export type RegenerateOutput = AnswerAgainOutput;

/** The user message answered again: the one supplied (an edit), or the turn's own, copied afresh (a regenerate). */
async function againMessage(env: SessionEnv, session: Session, input: AnswerAgainInput): Promise<string | AiMessage> {
  const stored = await env.uow.messages.ofTurns([input.turnId]);
  const asked = stored.map((item) => item.message).find((message) => message.role === AiRole.USER) ?? null;
  if (input.message !== undefined) {
    // an edit of a prompt command's message: the edit box held the typed line, so the new line is expanded as the first one was
    const wasCommand = asked?.content.some((part) => part.kind === "text" && part.source?.kind === TextSourceKind.CommandLine) === true;
    if (wasCommand && typeof input.message === "string") {
      return (await expandCommandMessage(env, session, aiMessageFromText(AiRole.USER, input.message, { caller: input.caller }), input.caller)).message;
    }
    return input.message;
  }
  if (asked === null) {
    throw new SessionNotFound("user_message_not_found", "that turn has no user message to answer again");
  }
  if (asked.content.length === 0) {
    throw new SessionRefused("empty_user_message", "that turn's user message is empty");
  }
  // the loop names it afresh
  return AiMessageSchema.parse({ id: null, role: AiRole.USER, content: asked.content, caller: asked.caller });
}

export type StartAnswerAgainOutput = {
  /** Its active timeline is now the new one; not committed until the caller commits. */
  readonly session: Session;
  readonly timeline: SessionTimeline;
  /** `pending`: a worker (or the caller, with `executeTurn`) runs it. */
  readonly turn: SessionTurn;
  readonly branchedFromTurnId: string | null;
};

/**
 * `answerAgain` without the loop: branch, and write the new turn `pending` on the new timeline (made active). Nothing runs and
 * nothing commits: the caller commits, then executes the turn (`executeTurn`) wherever it likes. The same refusals as
 * `answerAgain`, all before anything is written.
 */
export async function startAnswerAgain(env: SessionEnv, input: AnswerAgainInput): Promise<StartAnswerAgainOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
  await ensureCanRun(env, session);
  const source = await timelineOf(env, session, input.timelineId);
  const again = await againMessage(env, session, input);
  const branched = await branchIn(env, session, input.caller, {
    source,
    targetTurnId: input.turnId,
    reason: input.message !== undefined ? BranchReason.Edit : BranchReason.Regenerate,
  });
  const request = newTurnRequest({
    caller: input.caller,
    message: again,
    settings: input.settings ?? null,
    instructions: input.instructions ?? null,
    stream: input.stream ?? true,
    metadata: { ...(input.metadata ?? {}) },
  });
  const turn = await createTurn(env, session, branched.timeline, request, { activate: true });
  return { session, timeline: branched.timeline, turn, branchedFromTurnId: branched.timeline.branchedFromTurnId };
}

export function answerAgain(env: SessionEnv, input: AnswerAgainInput): SessionRun<AnswerAgainOutput> {
  async function* drive(run: SessionRun<AnswerAgainOutput>): AsyncGenerator<unknown, void, undefined> {
    const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
    // before the branch is made: a refused turn leaves nothing behind
    await ensureCanRun(env, session);
    const source = await timelineOf(env, session, input.timelineId);
    const again = await againMessage(env, session, input);
    const branched = await branchIn(env, session, input.caller, {
      source,
      targetTurnId: input.turnId,
      reason: input.message !== undefined ? BranchReason.Edit : BranchReason.Regenerate,
    });
    let result: TurnResult | null = null;
    for await (const item of runTurn(env, session, branched.timeline, again, {
      caller: input.caller,
      run,
      delegates: delegatesOf,
      settings: input.settings ?? null,
      instructions: input.instructions ?? null,
      stream: input.stream ?? true,
      metadata: input.metadata ?? {},
      activate: true,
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
      timeline: branched.timeline,
      turn: result.turn,
      response: result.response,
      branchedFromTurnId: branched.timeline.branchedFromTurnId,
    } satisfies AnswerAgainOutput;
  }
  return new SessionRun<AnswerAgainOutput>(drive);
}

/** Answer a turn's user message again, on a new branch. */
export function regenerate(env: SessionEnv, input: RegenerateInput): SessionRun<RegenerateOutput> {
  return answerAgain(env, input);
}
