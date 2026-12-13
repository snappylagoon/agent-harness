/**
 * Feedback: `rateTurn`, `rateMessage`, `edit*`, `remove*`, `getFeedback`: a person's 1, 2, 3 rating of a turn or of one
 * answer of it, and the way to fix or take back one given by accident.
 *
 * The platform's run rating, carried over: one rating per person and target, a different rating updates it in place, the
 * same one touches nothing. Giving a new rating enforces:
 *
 * - the rater is the caller, a person (a service has no opinion to record), and the session is theirs;
 * - the turn is terminal: a turn still in flight has no outcome to judge;
 * - the session's type collects feedback (`SessionConfig.feedback.collect`, set on the type; a type with no settings does
 *   not);
 * - only an assistant's answer is rated, never the user's message, a tool result or a step record.
 *
 * Editing and removing touch only the caller's own rating and skip those last three rules.
 *
 * Every write carries a `SessionFeedbackAttribution` and passes `checkAttribution` before anything is written, against the
 * rating it would change. **A claimed write never changes a verified rating** (`attribution_rejected`); a verified one may
 * change a claimed one, and the row then says `verified`.
 */

import { AiCallerKind } from "@agent-harness/core/Caller";
import type { AiCaller } from "@agent-harness/core/Caller";
import { AiRole } from "@agent-harness/core/Messages";
import { SessionAction } from "../Access";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import {
  SessionFeedbackTrust,
  SessionRating,
  sessionConfigCollectsFeedback,
  sessionFeedbackRate,
  sessionTurnStateTerminal,
} from "../records";
import type {
  Session,
  SessionFeedback,
  SessionFeedbackAttribution,
  SessionMessageFeedback,
  SessionTurn,
  SessionTurnFeedback,
} from "../records";
import { loadSession } from "./Support";
import type { SessionEnv } from "./Support";

/** Every rating, so a client never has to guess a missing key means none. */
export type Tally = Readonly<Record<SessionRating, number>>;

export type AttributionRule = (attribution: SessionFeedbackAttribution, existing: SessionFeedback | null) => void;

const MAX_COMMENT = 2000;

function tallyOf(counts: ReadonlyMap<SessionRating, number>): Tally {
  return {
    [SessionRating.Bad]: counts.get(SessionRating.Bad) ?? 0,
    [SessionRating.Neutral]: counts.get(SessionRating.Neutral) ?? 0,
    [SessionRating.Good]: counts.get(SessionRating.Good) ?? 0,
  };
}

function checkComment(comment: string | null | undefined): void {
  if (comment !== null && comment !== undefined && comment.length > MAX_COMMENT) {
    throw new SessionRefused("invalid_input", `a comment is at most ${MAX_COMMENT} characters`);
  }
}

function checkMessageId(messageId: string): void {
  if (messageId.length < 1) {
    throw new SessionRefused("invalid_input", "messageId must not be empty");
  }
}

// ── attribution ────────────────────────────────────────────────────────────────

function claimedNeverChangesVerified(attribution: SessionFeedbackAttribution, existing: SessionFeedback | null): void {
  if (
    existing !== null &&
    existing.trust === SessionFeedbackTrust.Verified &&
    attribution.trust === SessionFeedbackTrust.Claimed
  ) {
    throw new SessionForbidden("attribution_rejected", "a rating given as verified is changed only by a verified identity");
  }
}

/**
 * Each refuses a write by throwing, given its attribution and the rating it would change (null: a new one). A rule added
 * here applies to every write at once: rate, edit and remove.
 */
export const ATTRIBUTION_RULES: readonly AttributionRule[] = [claimedNeverChangesVerified];

/** Run every rule, before anything is written: a refusal leaves nothing behind. */
export function checkAttribution(attribution: SessionFeedbackAttribution, existing: SessionFeedback | null): void {
  for (const rule of ATTRIBUTION_RULES) {
    rule(attribution, existing);
  }
}

// ── the target ─────────────────────────────────────────────────────────────────

/** The turn of the caller's own session, when the caller is a person: all that touching a rating of one's own needs. */
async function ownTurn(
  env: SessionEnv,
  sessionId: string,
  turnId: string,
  caller: AiCaller,
): Promise<[Session, SessionTurn]> {
  if (caller.kind !== AiCallerKind.User) {
    throw new SessionForbidden("rater_not_a_person", "only a person rates a turn");
  }
  const session = await loadSession(env, sessionId, caller, { action: SessionAction.View });
  const turn = await env.uow.turns.get(turnId);
  if (turn === null || turn.sessionId !== session.id) {
    throw new SessionNotFound("turn_not_found", `no turn ${turnId} in this session`);
  }
  return [session, turn];
}

/** The turn, once the caller may give a new rating to it, or the reason they may not. */
async function rateableTurn(env: SessionEnv, sessionId: string, turnId: string, caller: AiCaller): Promise<SessionTurn> {
  const [session, turn] = await ownTurn(env, sessionId, turnId, caller);
  if (!sessionTurnStateTerminal(turn.state)) {
    throw new SessionConflict("turn_not_terminal", "a turn is rated once it has ended: it has no outcome until then");
  }
  await requireCollecting(env, session);
  return turn;
}

async function requireCollecting(env: SessionEnv, session: Session): Promise<void> {
  const settings = await env.uow.sessionTypes.latestSettings(session.sessionType);
  if (settings === null || !sessionConfigCollectsFeedback(settings.config)) {
    throw new SessionRefused("feedback_not_collected", `${session.sessionType} sessions do not collect feedback`);
  }
}

// ── rate a turn ────────────────────────────────────────────────────────────────

export type RateTurnInput = {
  /** The rater: never a body field. */
  readonly caller: AiCaller;
  /** How far the client vouches for the caller: required, never assumed. */
  readonly attribution: SessionFeedbackAttribution;
  readonly sessionId: string;
  readonly turnId: string;
  readonly rating: SessionRating;
  readonly comment?: string | null;
};

export type RateTurnOutput = {
  readonly feedback: SessionTurnFeedback;
  /** False when the same rating, comment and attribution were already there: nothing was written. */
  readonly changed: boolean;
  readonly tally: Tally;
};

export async function rateTurn(env: SessionEnv, input: RateTurnInput): Promise<RateTurnOutput> {
  checkComment(input.comment);
  const turn = await rateableTurn(env, input.sessionId, input.turnId, input.caller);
  const repository = env.uow.feedback;
  const now = env.clock.now();
  let feedback = await repository.turnFeedback(turn.id, input.caller.id);
  checkAttribution(input.attribution, feedback);
  let changed: boolean;
  if (feedback === null) {
    feedback = {
      turnId: turn.id,
      reviewedBy: input.caller.id,
      rating: input.rating,
      trust: input.attribution.trust,
      surface: input.attribution.surface,
      comment: input.comment ?? null,
      createdAt: now,
      updatedAt: now,
    };
    await repository.add(feedback);
    changed = true;
  } else {
    changed = sessionFeedbackRate(feedback, input.rating, input.comment ?? null, input.attribution, now);
    if (changed) {
      await repository.save(feedback);
    }
  }
  return { feedback, changed, tally: tallyOf(await repository.turnTally(turn.id)) };
}

// ── rate a message ─────────────────────────────────────────────────────────────

export type RateMessageInput = {
  readonly caller: AiCaller;
  readonly attribution: SessionFeedbackAttribution;
  readonly sessionId: string;
  readonly turnId: string;
  readonly messageId: string;
  readonly rating: SessionRating;
  readonly comment?: string | null;
};

export type RateMessageOutput = {
  readonly feedback: SessionMessageFeedback;
  readonly changed: boolean;
  readonly tally: Tally;
};

async function rateableMessage(env: SessionEnv, turn: SessionTurn, messageId: string): Promise<string> {
  const message = await env.uow.messages.get(turn.id, messageId);
  if (message === null) {
    throw new SessionNotFound("message_not_found", `no message '${messageId}' in this turn`);
  }
  if (message.message.role !== AiRole.ASSISTANT) {
    throw new SessionRefused("message_not_rateable", "only an assistant's answer is rated");
  }
  return message.id;
}

export async function rateMessage(env: SessionEnv, input: RateMessageInput): Promise<RateMessageOutput> {
  checkMessageId(input.messageId);
  checkComment(input.comment);
  const turn = await rateableTurn(env, input.sessionId, input.turnId, input.caller);
  const messageId = await rateableMessage(env, turn, input.messageId);
  const repository = env.uow.feedback;
  const now = env.clock.now();
  let feedback = await repository.messageFeedback(turn.id, messageId, input.caller.id);
  checkAttribution(input.attribution, feedback);
  let changed: boolean;
  if (feedback === null) {
    feedback = {
      turnId: turn.id,
      messageId,
      reviewedBy: input.caller.id,
      rating: input.rating,
      trust: input.attribution.trust,
      surface: input.attribution.surface,
      comment: input.comment ?? null,
      createdAt: now,
      updatedAt: now,
    };
    await repository.add(feedback);
    changed = true;
  } else {
    changed = sessionFeedbackRate(feedback, input.rating, input.comment ?? null, input.attribution, now);
    if (changed) {
      await repository.save(feedback);
    }
  }
  return { feedback, changed, tally: tallyOf(await repository.messageTally(turn.id, messageId)) };
}

// ── edit and remove ────────────────────────────────────────────────────────────
//
// A rating given by accident is the caller's to fix. These touch only the caller's own rating (it is keyed by who gave it)
// and skip the rules for giving a new one. The attribution rules still apply.

/** Change what is there; what is left out is kept. `comment: null` clears the comment, leaving it `undefined` keeps it. */
export type EditTurnFeedbackInput = {
  readonly caller: AiCaller;
  readonly attribution: SessionFeedbackAttribution;
  readonly sessionId: string;
  readonly turnId: string;
  readonly rating?: SessionRating | null;
  readonly comment?: string | null;
};

export type EditTurnFeedbackOutput = RateTurnOutput;

export type EditMessageFeedbackInput = EditTurnFeedbackInput & { readonly messageId: string };

export type EditMessageFeedbackOutput = RateMessageOutput;

/**
 * Apply an edit to a rating the caller has: a rating left out is kept, and so is a comment left out. The attribution is
 * always the edit's: the row says how far whoever changed it last was trusted.
 */
function edited(feedback: SessionFeedback, input: EditTurnFeedbackInput, at: Date): boolean {
  checkAttribution(input.attribution, feedback);
  return sessionFeedbackRate(
    feedback,
    input.rating ?? feedback.rating,
    input.comment !== undefined ? input.comment : feedback.comment,
    input.attribution,
    at,
  );
}

export async function editTurnFeedback(env: SessionEnv, input: EditTurnFeedbackInput): Promise<EditTurnFeedbackOutput> {
  checkComment(input.comment);
  const [, turn] = await ownTurn(env, input.sessionId, input.turnId, input.caller);
  const repository = env.uow.feedback;
  const feedback = await repository.turnFeedback(turn.id, input.caller.id);
  if (feedback === null) {
    throw new SessionNotFound("feedback_not_found", "you have not rated this turn: rate it instead");
  }
  const changed = edited(feedback, input, env.clock.now());
  if (changed) {
    await repository.save(feedback);
  }
  return { feedback, changed, tally: tallyOf(await repository.turnTally(turn.id)) };
}

export async function editMessageFeedback(
  env: SessionEnv,
  input: EditMessageFeedbackInput,
): Promise<EditMessageFeedbackOutput> {
  checkMessageId(input.messageId);
  checkComment(input.comment);
  const [, turn] = await ownTurn(env, input.sessionId, input.turnId, input.caller);
  const repository = env.uow.feedback;
  const feedback = await repository.messageFeedback(turn.id, input.messageId, input.caller.id);
  if (feedback === null) {
    throw new SessionNotFound("feedback_not_found", "you have not rated this message: rate it instead");
  }
  const changed = edited(feedback, input, env.clock.now());
  if (changed) {
    await repository.save(feedback);
  }
  return { feedback, changed, tally: tallyOf(await repository.messageTally(turn.id, input.messageId)) };
}

export type RemoveTurnFeedbackInput = {
  readonly caller: AiCaller;
  readonly attribution: SessionFeedbackAttribution;
  readonly sessionId: string;
  readonly turnId: string;
};

export type RemoveTurnFeedbackOutput = {
  /** False when there was nothing to remove: taking a rating back twice is not an error. */
  readonly removed: boolean;
  readonly tally: Tally;
};

export type RemoveMessageFeedbackInput = RemoveTurnFeedbackInput & { readonly messageId: string };

export type RemoveMessageFeedbackOutput = RemoveTurnFeedbackOutput;

/** Take the caller's rating of a turn back, as if it had never been given. */
export async function removeTurnFeedback(
  env: SessionEnv,
  input: RemoveTurnFeedbackInput,
): Promise<RemoveTurnFeedbackOutput> {
  const [, turn] = await ownTurn(env, input.sessionId, input.turnId, input.caller);
  const repository = env.uow.feedback;
  const feedback = await repository.turnFeedback(turn.id, input.caller.id);
  if (feedback !== null) {
    checkAttribution(input.attribution, feedback);
    await repository.delete(feedback);
  }
  return { removed: feedback !== null, tally: tallyOf(await repository.turnTally(turn.id)) };
}

/** Take the caller's rating of a message back, as if it had never been given. */
export async function removeMessageFeedback(
  env: SessionEnv,
  input: RemoveMessageFeedbackInput,
): Promise<RemoveMessageFeedbackOutput> {
  checkMessageId(input.messageId);
  const [, turn] = await ownTurn(env, input.sessionId, input.turnId, input.caller);
  const repository = env.uow.feedback;
  const feedback = await repository.messageFeedback(turn.id, input.messageId, input.caller.id);
  if (feedback !== null) {
    checkAttribution(input.attribution, feedback);
    await repository.delete(feedback);
  }
  return { removed: feedback !== null, tally: tallyOf(await repository.messageTally(turn.id, input.messageId)) };
}

// ── read ───────────────────────────────────────────────────────────────────────

/**
 * A turn's, or one message's when `messageId` is given. Reading needs no terminal turn and no collecting type: what was
 * rated stays readable.
 */
export type GetFeedbackInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turnId: string;
  readonly messageId?: string | null;
};

export type GetFeedbackOutput = {
  /** Null is a valid answer: nobody has rated this, not an error. */
  readonly myRating: SessionRating | null;
  readonly myComment: string | null;
  /** The caller's rating whole, its attribution too. */
  readonly mine: SessionTurnFeedback | SessionMessageFeedback | null;
  readonly tally: Tally;
};

export async function getFeedback(env: SessionEnv, input: GetFeedbackInput): Promise<GetFeedbackOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const turn = await env.uow.turns.get(input.turnId);
  if (turn === null || turn.sessionId !== session.id) {
    throw new SessionNotFound("turn_not_found", `no turn ${input.turnId} in this session`);
  }
  const repository = env.uow.feedback;
  let mine: SessionTurnFeedback | SessionMessageFeedback | null;
  let counts: ReadonlyMap<SessionRating, number>;
  if (input.messageId === null || input.messageId === undefined) {
    mine = await repository.turnFeedback(turn.id, input.caller.id);
    counts = await repository.turnTally(turn.id);
  } else {
    if ((await env.uow.messages.get(turn.id, input.messageId)) === null) {
      throw new SessionNotFound("message_not_found", `no message '${input.messageId}' in this turn`);
    }
    mine = await repository.messageFeedback(turn.id, input.messageId, input.caller.id);
    counts = await repository.messageTally(turn.id, input.messageId);
  }
  return {
    myRating: mine !== null ? mine.rating : null,
    myComment: mine !== null ? mine.comment : null,
    mine,
    tally: tallyOf(counts),
  };
}
