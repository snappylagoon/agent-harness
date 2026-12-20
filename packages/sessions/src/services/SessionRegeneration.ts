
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
  readonly turnId: string;
  readonly message?: string | AiMessage;
  readonly timelineId?: string | null;
  readonly settings?: AiAgentConfig | null;
  readonly instructions?: string | null;
  readonly stream?: boolean;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly newTimelineId?: string | null;
  readonly externalRef?: string | null;
};

export type AnswerAgainOutput = {
  readonly session: Session;
  readonly timeline: SessionTimeline;
  readonly turn: SessionTurn;
  readonly response: AiAgentResponse;
  readonly branchedFromTurnId: string | null;
};

export type AnswerAgainReconcile = {
  readonly userMessage: AiMessage;
  readonly sharedTurns: number;
};

export type RegenerateInput = Omit<AnswerAgainInput, "message">;
export type RegenerateOutput = AnswerAgainOutput;

async function againMessage(env: SessionEnv, session: Session, input: AnswerAgainInput): Promise<string | AiMessage> {
  const stored = await env.uow.messages.ofTurns([input.turnId]);
  const asked = stored.map((item) => item.message).find((message) => message.role === AiRole.USER) ?? null;
  if (input.message !== undefined) {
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
  return AiMessageSchema.parse({ id: null, role: AiRole.USER, content: asked.content, caller: asked.caller });
}

export type StartAnswerAgainOutput = {
  readonly session: Session;
  readonly timeline: SessionTimeline;
  readonly turn: SessionTurn;
  readonly branchedFromTurnId: string | null;
  readonly replayed: boolean;
} & AnswerAgainReconcile;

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

function messageOfRequest(message: string | AiMessage): AiMessage {
  return typeof message === "string" ? aiMessageFromText(AiRole.USER, message) : message;
}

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

export function regenerate(env: SessionEnv, input: RegenerateInput): SessionRun<RegenerateOutput> {
  return answerAgain(env, input);
}
