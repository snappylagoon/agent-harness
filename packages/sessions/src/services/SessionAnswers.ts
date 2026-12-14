/**
 * `answerTurn`: a person's answer to what a turn asks, from anywhere, whether the turn holds or waits.
 *
 * A turn that **holds** a call for a person (`awaiting_approval`: its process waits, for `approvals.approvalTimeout`) gets the
 * answer through the session store: a session request of kind `answer`, which the worker holding the turn takes up on its
 * next beat and hands to the hold (`Answers.ts`). A turn that **waits** (`awaiting_input`: suspended, no process holds it) is
 * resolved as `resolveTurn` resolves it. Either way the caller is checked as for running the session, and the answer is
 * theirs: it carries their id.
 *
 * An answer given twice is one request (its key is the turn and the ask); one given to a turn that neither holds nor waits
 * is refused (`not_awaiting`); one nobody takes in time expires with the queue's sweep.
 */

import { type AiAnswer, AiAnswerSchema } from "@agent-harness/core/ask/Answers";
import { AiAnswerOutcome, type AiApprovalDuration, type AiReply } from "@agent-harness/core/ask/index";
import type { AiCaller } from "@agent-harness/core/Caller";
import { jsonCopy } from "@agent-harness/core/JsonCopy";
import { AiRole, aiMessageFromText, aiMessageWithCaller } from "@agent-harness/core/Messages";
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
import { actorOfCaller } from "./TurnStart";
import { type SessionEnv, loadSession } from "./Support";

/** An answer nobody takes is swept after this (15 minutes); a hold is long over by then. */
export const ANSWER_TTL_MS = 15 * 60 * 1000;

export type AnswerTurnInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turnId: string;
  readonly askId: string;
  /** `declined`: the person turns the ask down without answering it (no approval, no replies; a reason may say why). Default `answered`. */
  readonly outcome?: AiAnswerOutcome;
  /** An approval's yes or no. */
  readonly approved?: boolean | null;
  /** Why, or what to do instead: what the model reads with a no. */
  readonly reason?: string;
  /** How long a yes holds ("don't ask again": the session). */
  readonly duration?: AiApprovalDuration | null;
  /** A question's answers. */
  readonly replies?: readonly AiReply[];
};

export type AnswerTurnOutput = {
  /** True: relayed to the process holding the turn; false: the waiting turn was resolved. */
  readonly held: boolean;
  readonly requestId: string | null;
};

/** A declined ask carries no approval and no replies, only a reason (`invalid_answer`): checked before the answer is built, whatever asks. */
export function requireCleanDecline(input: { readonly outcome?: AiAnswerOutcome; readonly approved?: boolean | null; readonly replies?: readonly unknown[] }): void {
  if (input.outcome === AiAnswerOutcome.Declined && ((input.approved ?? null) !== null || (input.replies?.length ?? 0) > 0)) {
    throw new SessionRefused("invalid_answer", "a declined ask carries no approval and no replies, only a reason");
  }
}

/** Answer an ask of a turn that holds it or waits on it. Does not commit. */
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
  return { held: true, requestId: request.id };
}

/** The `answer` action of the turn: who answered, from the authenticated caller. */
async function recordAnswer(env: SessionEnv, input: AnswerTurnInput, turnId: string, requestId: string | null): Promise<void> {
  const actor = actorOfCaller(input.caller);
  await env.uow.turnActions.append(
    newSessionTurnAction({ sessionId: input.sessionId, turnId, requestId, kind: TurnActionKind.Answer, actorId: actor.id, actorKind: actor.kind }),
  );
}
