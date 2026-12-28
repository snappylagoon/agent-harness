
import { type AiAnswer, AiAnswerSchema } from "@agent-harness/core/Authoring";
import { AiAnswerOutcome, type AiApprovalDuration, type AiReplyInput } from "@agent-harness/core/Authoring";
import type { AiCaller } from "@agent-harness/core/Authoring";
import { jsonCopy } from "@agent-harness/core/Authoring";
import { AiRole, aiMessageFromText, aiMessageWithCaller } from "@agent-harness/core/Authoring";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import {
  SessionRequestDisposition,
  SessionRequestKind,
  SessionRequestState,
  SessionTurnState,
  TurnActionKind,
  newSessionRequest,
  newSessionTurnAction,
} from "../records";
import { resolveTurn } from "./SessionResolution";
import { heldAskId } from "./SessionWaiting";
import { actorOfCaller } from "./TurnStart";
import { type SessionEnv, loadSession, wakeTurnAfterCommit } from "./Support";

export const ANSWER_TTL_MS = 15 * 60 * 1000;

export type AnswerTurnInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turnId: string;
  readonly askId: string;
  readonly outcome?: AiAnswerOutcome;
  readonly approved?: boolean | null;
  readonly reason?: string;
  readonly duration?: AiApprovalDuration | null;
  readonly replies?: readonly AiReplyInput[];
};

export type AnswerTurnOutput = {
  readonly held: boolean;
  readonly requestId: string | null;
};

export function requireCleanDecline(input: { readonly outcome?: AiAnswerOutcome; readonly approved?: boolean | null; readonly replies?: readonly unknown[] }): void {
  if (input.outcome === AiAnswerOutcome.Declined && ((input.approved ?? null) !== null || (input.replies?.length ?? 0) > 0)) {
    throw new SessionRefused("invalid_answer", "a declined ask carries no approval and no replies, only a reason");
  }
}

export async function answerTurn(env: SessionEnv, input: AnswerTurnInput): Promise<AnswerTurnOutput> {
  requireCleanDecline(input);
  const uow = env.uow;
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
  const turn = await uow.turns.get(input.turnId);
  if (turn === null || turn.sessionId !== session.id) {
    throw new SessionNotFound("turn_not_found", `no turn ${input.turnId} in this session`);
  }
  const now = env.clock.now();
  const answer: AiAnswer = AiAnswerSchema.parse({
    askId: input.askId,
    by: input.caller.id,
    at: now,
    ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
    approved: input.approved ?? null,
    reason: input.reason ?? "",
    duration: input.duration ?? null,
    replies: input.replies ?? [],
  });
  if (turn.state === SessionTurnState.AwaitingInput) {
    await recordAnswer(env, input, turn.id, null);
    await resolveTurn(env, { caller: input.caller, sessionId: session.id, turnId: turn.id, resolutions: [answer] });
    return { held: false, requestId: null };
  }
  if (turn.state !== SessionTurnState.AwaitingApproval) {
    throw new SessionConflict("not_awaiting", `turn ${turn.id} is ${turn.state}: it asks nobody anything now`);
  }
  await requireMatchingAsk(env, turn.id, input.askId);
  const key = `answer:${turn.id}:${input.askId}`;
  const seen = await uow.requests.byKey(session.id, key);
  if (seen !== null) {
    return { held: true, requestId: seen.id };
  }
  const words = input.reason || (input.approved === true ? "yes" : input.approved === false ? "no" : "answered");
  const request = newSessionRequest({
    sessionId: session.id,
    seq: await uow.requests.nextSeq(session.id),
    content: aiMessageWithCaller(aiMessageFromText(AiRole.USER, words), input.caller),
    authorId: input.caller.id,
    authorKind: input.caller.kind,
    kind: SessionRequestKind.Answer,
    disposition: SessionRequestDisposition.Inject,
    state: SessionRequestState.Queued,
    options: { turn_id: turn.id, ask_id: input.askId, answer: jsonCopy(answer) as Record<string, unknown> },
    idempotencyKey: key,
    expiresAt: new Date(now.getTime() + ANSWER_TTL_MS),
  });
  await uow.requests.add(request);
  await recordAnswer(env, input, turn.id, request.id);
  wakeTurnAfterCommit(env, turn.id);
  return { held: true, requestId: request.id };
}

/**
 * A turn that holds a call takes its answer by ask id. An id of the other kind for a call that waits (an approval for a question, or the reverse)
 * matches no ask: the turn would keep waiting and the answer would sit in the queue until it expired. It is refused here, so the person sees it.
 */
async function requireMatchingAsk(env: SessionEnv, turnId: string, askId: string): Promise<void> {
  const at = askId.indexOf(":");
  if (at < 0) {
    return;
  }
  const toolUseId = askId.slice(at + 1);
  const call = (await env.uow.toolCalls.ofTurn(turnId)).find((row) => row.toolUseId === toolUseId && row.state === "awaiting_reply");
  if (call === undefined) {
    return;
  }
  const expected = heldAskId(call.call.name, toolUseId);
  if (askId !== expected) {
    throw new SessionRefused("invalid_answer", `${call.call.name} waits on the ask '${expected}': the answer named '${askId}', which is not an ask of this call`);
  }
}

async function recordAnswer(env: SessionEnv, input: AnswerTurnInput, turnId: string, requestId: string | null): Promise<void> {
  const actor = actorOfCaller(input.caller);
  await env.uow.turnActions.append(
    newSessionTurnAction({ sessionId: input.sessionId, turnId, requestId, kind: TurnActionKind.Answer, actorId: actor.id, actorKind: actor.kind }),
  );
}
