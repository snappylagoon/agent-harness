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
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { specOf } from "../Spec";
import { BranchReason, type Session, type SessionTimeline, type SessionTurn } from "../records";
import { SessionRun } from "./Run";
import { turnRequestOf } from "./TurnRequest";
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
  /** The id the client chose for the new branch: it can draw the branch before the answer comes. Taken: `timeline_exists`. */
  readonly newTimelineId?: string | null;
  /** The client's id for the new turn: the same one sent twice returns the first branch, never makes a second. */
  readonly externalRef?: string | null;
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

/** What a client needs to draw the new branch without reading the transcript: the new turn's user message and how many turns it shares. */
export type AnswerAgainReconcile = {
  /** The message the new turn answers (a regenerate: the old one's content, `id` null; the loop names it). */
  readonly userMessage: AiMessage;
  /** How many turns the new branch shares with the one it came from (the unchanged prefix). */
  readonly sharedTurns: number;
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
  /** True when the client's `externalRef` found its branch already made: nothing was written and nothing should run. */
  readonly replayed: boolean;
} & AnswerAgainReconcile;

/**
 * `answerAgain` without the loop: branch, and write the new turn `pending` on the new timeline (made active). Nothing runs and
 * nothing commits: the caller commits, then executes the turn (`executeTurn`) wherever it likes. The same refusals as
 * `answerAgain`, all before anything is written.
 */
export async function startAnswerAgain(env: SessionEnv, input: AnswerAgainInput): Promise<StartAnswerAgainOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
  const replay = await replayOf(env, session, input);
  if (replay !== null) {
    return replay;
  }
  await ensureCanRun(env, session);
  const source = await timelineOf(env, session, input.timelineId);
  const again = await againMessage(env, session, input);
  const branched = await branchIn(env, session, input.caller, {
    source,
    targetTurnId: input.turnId,
    reason: input.message !== undefined ? BranchReason.Edit : BranchReason.Regenerate,
    timelineId: input.newTimelineId ?? null,
  });
  const request = newTurnRequest({
    caller: input.caller,
    message: again,
    settings: input.settings ?? null,
    instructions: input.instructions ?? null,
    stream: input.stream ?? true,
    metadata: { ...(input.metadata ?? {}) },
  });
  // the session was checked above and the branch holds only turns that ended: no second check, no history read
  const turn = await createTurn(env, session, branched.timeline, request, {
    activate: true,
    externalRef: input.externalRef ?? null,
    branched: { head: branched.last, spec: specOf(branched.target) },
  });
  return {
    session,
    timeline: branched.timeline,
    turn,
    branchedFromTurnId: branched.timeline.branchedFromTurnId,
    replayed: false,
    userMessage: messageOfRequest(again),
    sharedTurns: branched.sharedTurns,
  };
}

/** The request's message as a stored one: a plain string becomes a user message of the caller's. */
function messageOfRequest(message: string | AiMessage): AiMessage {
  return typeof message === "string" ? aiMessageFromText(AiRole.USER, message) : message;
}

/**
 * The client's `externalRef` names a turn of this session already: its branch is returned as it is, so a request sent twice
 * (a retry after a lost answer) makes one branch. Another session's turn with that ref is `external_ref_taken`.
 */
async function replayOf(env: SessionEnv, session: Session, input: AnswerAgainInput): Promise<StartAnswerAgainOutput | null> {
  if (input.externalRef === undefined || input.externalRef === null) {
    return null;
  }
  const seen = await env.uow.turns.byExternalRef(session.tenant, input.externalRef);
  if (seen === null) {
    return null;
  }
  const timeline = seen.sessionId === session.id ? await env.uow.timelines.get(seen.originTimelineId) : null;
  if (timeline === null) {
    throw new SessionConflict("external_ref_taken", `${JSON.stringify(input.externalRef)} names a turn that is not a branch of this session`);
  }
  return {
    session,
    timeline,
    turn: seen,
    branchedFromTurnId: timeline.branchedFromTurnId,
    replayed: true,
    userMessage: messageOfRequest(turnRequestOf(seen.request).message),
    sharedTurns: seen.depth - 1,
  };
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
