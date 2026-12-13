import { assertNever } from "@agent-harness/core";
import type { AiMessage } from "@agent-harness/core/Messages";
import { newId } from "@agent-harness/core/Ids";
import type { Init } from "./Init";

/**
 * What a person asked of a session while it was busy: a `SessionRequest`, kept until it is applied.
 *
 * A session runs one turn at a time. A message that arrives while one is running, waiting for a person, or already
 * pending is not refused: it is **queued**, and the queue becomes turns at the boundaries. A *steer* is a message that
 * changes a turn in flight (`inject` adds to what it is doing, `redirect` changes its goal); a steer that finds no turn
 * running is just a message.
 *
 * The content is stored as authored (an `AiMessage`), not as a `SessionMessage`. Nothing is ever deleted: a withdrawn,
 * expired or coalesced request keeps its row, because "the message I sent was never answered" has to be answerable.
 */
export const SessionRequestKind = {
  /** The next thing to say. */
  Message: "message",
  /** A change to a turn in flight. */
  Steer: "steer",
  /** A person's answer to what a held turn asks (`answer_turn`): never a message, never a turn. */
  Answer: "answer",
} as const;
export type SessionRequestKind = (typeof SessionRequestKind)[keyof typeof SessionRequestKind];

export const SessionRequestDisposition = {
  /** Drains when the turn that is running ends. */
  NextTurn: "next_turn",
  /** Added to the running turn, before its next model call; a batch of tool calls is waited for. */
  Inject: "inject",
  /** The running turn's open calls are abandoned, and this is what it does instead. */
  Redirect: "redirect",
} as const;
export type SessionRequestDisposition = (typeof SessionRequestDisposition)[keyof typeof SessionRequestDisposition];

export const SessionRequestState = {
  Queued: "queued",
  /** It became a turn (or, a steer, a message of the turn it steered): `appliedToTurnId`. */
  Applied: "applied",
  /** Joined to a later message of the same author: `coalescedIntoId`. */
  Coalesced: "coalesced",
  /** Its author took it back while it was queued. */
  Withdrawn: "withdrawn",
  /** Past `expiresAt`, never applied. */
  Expired: "expired",
  /** Cleared (a cancel that said to forget the queue), or it could not run (`reason`). */
  Dropped: "dropped",
} as const;
export type SessionRequestState = (typeof SessionRequestState)[keyof typeof SessionRequestState];
/** Every request state, in the enum's order. */
export const REQUEST_STATES: readonly SessionRequestState[] = Object.values(SessionRequestState);

/**
 * What can happen to a request, as one table (`requestStep`): it leaves `queued` once, for one of five ends, and an ended
 * request never moves again. The repository writes a move as one conditional `UPDATE ... WHERE state = queued`.
 */
export const RequestEventKind = {
  /** It became a turn, or a message of the turn it steered (`appliedToTurnId`). */
  Apply: "apply",
  /** It joined a later message (`coalescedIntoId`). */
  Coalesce: "coalesce",
  /** Past `expiresAt`. */
  Expire: "expire",
  /** Cleared, or it could not run (`reason`). */
  Drop: "drop",
  /** Its author took it back. */
  Withdraw: "withdraw",
} as const;
export type RequestEventKind = (typeof RequestEventKind)[keyof typeof RequestEventKind];

/** Where `event` takes a request in `state`; null when it has ended already. */
export function requestStep(state: SessionRequestState, event: RequestEventKind): SessionRequestState | null {
  if (state !== SessionRequestState.Queued) {
    return null;
  }
  switch (event) {
    case RequestEventKind.Apply:
      return SessionRequestState.Applied;
    case RequestEventKind.Coalesce:
      return SessionRequestState.Coalesced;
    case RequestEventKind.Expire:
      return SessionRequestState.Expired;
    case RequestEventKind.Drop:
      return SessionRequestState.Dropped;
    case RequestEventKind.Withdraw:
      return SessionRequestState.Withdrawn;
    default:
      return assertNever(event);
  }
}

/** The states `event` can start from: only `queued`. */
export function requestSources(event: RequestEventKind): readonly SessionRequestState[] {
  return REQUEST_STATES.filter((state) => requestStep(state, event) !== null);
}

/** The state `event` leaves a request in. */
export function requestTarget(event: RequestEventKind): SessionRequestState {
  return requestStep(SessionRequestState.Queued, event) ?? assertNever(event as never);
}


/**
 * A steer's `options` key: the running turn that has taken it (handed it to its loop, which applies it at its next
 * boundary). Set by that turn's heartbeat before the loop has it; a withdraw refuses a steer its turn is still running
 * with.
 */
export const TAKEN_BY = "taken_by_turn";

/**
 * A request's `options` keys the queue editor writes (no column: a store made before them has none, and `options` is the
 * request's own bag). `edited_at` is when its text was last replaced in place (ISO time); `edit_lease` is the lease that did
 * it, so a retried commit with the same lease finds its work done; `promoted_at` is when a queued message became a steer
 * (`promoteRequest`): the row keeps its id, its key and its place, and says it was promoted.
 */
export const EDITED_AT = "edited_at";
export const EDIT_LEASE = "edit_lease";
export const PROMOTED_AT = "promoted_at";

/** The running turn that has taken this steer (handed it to its loop), or null: the one reader of the `taken_by_turn` option. */
export function requestTakenBy(request: Pick<SessionRequest, "options">): string | null {
  const taken = request.options[TAKEN_BY];
  return taken === undefined || taken === null ? null : String(taken);
}

/** The options with this steer marked as taken by `turnId`: the one writer of the `taken_by_turn` option. */
export function requestTakenOptions(request: Pick<SessionRequest, "options">, turnId: string): Record<string, unknown> {
  return { ...request.options, [TAKEN_BY]: turnId };
}

/** When the request's text was replaced in place, or null. */
export function requestEditedAt(request: SessionRequest): string | null {
  const at = request.options[EDITED_AT];
  return typeof at === "string" ? at : null;
}

/** When the request was promoted from a queued message to a steer, or null. */
export function requestPromotedAt(request: SessionRequest): string | null {
  const at = request.options[PROMOTED_AT];
  return typeof at === "string" ? at : null;
}

export type SessionRequest = {
  sessionId: string;
  /** The queue's order: per session, gapless, assigned under the session's lock. */
  seq: number;
  content: AiMessage;
  authorId: string;
  id: string;
  /** `AiCallerKind`: what a turn started for it is for. */
  authorKind: string;
  kind: SessionRequestKind;
  disposition: SessionRequestDisposition;
  state: SessionRequestState;
  /** What the turn it starts is asked besides the message (`TurnRequest`). */
  options: Record<string, unknown>;
  /** A redirect's why; for a dropped request, why it was. */
  reason: string | null;
  /** Unique per session: a retried send is the same request. */
  idempotencyKey: string | null;
  /** The timeline its turn goes on; null: the session's active one at the drain. */
  timelineId: string | null;
  appliedToTurnId: string | null;
  coalescedIntoId: string | null;
  expiresAt: Date | null;
  createdAt: Date | null;
  appliedAt: Date | null;
};

export function newSessionRequest(
  init: Init<SessionRequest, "sessionId" | "seq" | "content" | "authorId">,
): SessionRequest {
  return {
    id: newId(),
    authorKind: "user",
    kind: SessionRequestKind.Message,
    disposition: SessionRequestDisposition.NextTurn,
    state: SessionRequestState.Queued,
    options: {},
    reason: null,
    idempotencyKey: null,
    timelineId: null,
    appliedToTurnId: null,
    coalescedIntoId: null,
    expiresAt: null,
    createdAt: null,
    appliedAt: null,
    ...init,
  };
}
