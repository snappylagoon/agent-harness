import { assertNever } from "@agent-harness/core";
import type { AiMessage } from "@agent-harness/core/Messages";
import { newId } from "@agent-harness/core/Ids";
import type { Init } from "./Init";

export const SessionRequestKind = {
  Message: "message",
  Steer: "steer",
  Answer: "answer",
} as const;
export type SessionRequestKind = (typeof SessionRequestKind)[keyof typeof SessionRequestKind];

export const SessionRequestDisposition = {
  NextTurn: "next_turn",
  Inject: "inject",
  Redirect: "redirect",
} as const;
export type SessionRequestDisposition = (typeof SessionRequestDisposition)[keyof typeof SessionRequestDisposition];

export const SessionRequestState = {
  Queued: "queued",
  Applied: "applied",
  Coalesced: "coalesced",
  Withdrawn: "withdrawn",
  Expired: "expired",
  Dropped: "dropped",
} as const;
export type SessionRequestState = (typeof SessionRequestState)[keyof typeof SessionRequestState];
export const REQUEST_STATES: readonly SessionRequestState[] = Object.values(SessionRequestState);

export const RequestEventKind = {
  Apply: "apply",
  Coalesce: "coalesce",
  Expire: "expire",
  Drop: "drop",
  Withdraw: "withdraw",
} as const;
export type RequestEventKind = (typeof RequestEventKind)[keyof typeof RequestEventKind];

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

export function requestSources(event: RequestEventKind): readonly SessionRequestState[] {
  return REQUEST_STATES.filter((state) => requestStep(state, event) !== null);
}

export function requestTarget(event: RequestEventKind): SessionRequestState {
  return requestStep(SessionRequestState.Queued, event) ?? assertNever(event as never);
}


export const TAKEN_BY = "taken_by_turn";

export const EDITED_AT = "edited_at";
export const EDIT_LEASE = "edit_lease";
export const PROMOTED_AT = "promoted_at";
export const ASSIGNMENT_FOLLOW_UP = "assignment_follow_up";
/** Legacy persisted marker. */
export const DELEGATE_FOLLOW_UP = "delegate_follow_up";
export const STEER_NO_INTERRUPT = "no_interrupt";

export function requestInterrupts(request: Pick<SessionRequest, "authorKind" | "options">): boolean {
  if (request.options[STEER_NO_INTERRUPT] === true) {
    return false;
  }
  return request.authorKind === "user";
}

export function requestTakenBy(request: Pick<SessionRequest, "options">): string | null {
  const taken = request.options[TAKEN_BY];
  return taken === undefined || taken === null ? null : String(taken);
}

export function requestTakenOptions(request: Pick<SessionRequest, "options">, turnId: string): Record<string, unknown> {
  return { ...request.options, [TAKEN_BY]: turnId };
}

export function requestEditedAt(request: SessionRequest): string | null {
  const at = request.options[EDITED_AT];
  return typeof at === "string" ? at : null;
}

export function requestPromotedAt(request: SessionRequest): string | null {
  const at = request.options[PROMOTED_AT];
  return typeof at === "string" ? at : null;
}

export type SessionRequest = {
  sessionId: string;
  seq: number;
  content: AiMessage;
  authorId: string;
  id: string;
  authorKind: string;
  kind: SessionRequestKind;
  disposition: SessionRequestDisposition;
  state: SessionRequestState;
  options: Record<string, unknown>;
  reason: string | null;
  idempotencyKey: string | null;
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
