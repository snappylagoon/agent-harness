import { assertNever } from "@agent-harness/core";
import type { AiMessage } from "@agent-harness/core/Authoring";
import { newId } from "@agent-harness/core/Authoring";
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
export const REQUEST_ATTEMPT = "delivery_attempt";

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

export const RequestAttemptState = {
  None: "none",
  Reserved: "reserved",
  Awaiting: "awaiting",
  Accepted: "accepted",
  Applied: "applied",
  Uncertain: "uncertain",
  Resolved: "resolved",
} as const;
export type RequestAttemptState = (typeof RequestAttemptState)[keyof typeof RequestAttemptState];
export const REQUEST_ATTEMPT_STATES: readonly RequestAttemptState[] = Object.values(RequestAttemptState);

export const RequestAttemptUncertainty = {
  Crash: "crash",
  AmbiguousWrite: "ambiguous_write",
  Deadline: "deadline",
  TerminalExit: "terminal_exit",
} as const;
export type RequestAttemptUncertainty = (typeof RequestAttemptUncertainty)[keyof typeof RequestAttemptUncertainty];

export const RequestAttemptResolution = {
  Dismissed: "dismissed",
  Resent: "resent",
} as const;
export type RequestAttemptResolution = (typeof RequestAttemptResolution)[keyof typeof RequestAttemptResolution];

export type RequestAttemptIdentity = {
  readonly sessionId: string;
  readonly requestId: string;
  readonly turnId: string;
  readonly attemptId: string;
  readonly owner: string;
};

export type RequestAttempt =
  | { readonly state: typeof RequestAttemptState.None }
  | (RequestAttemptIdentity & { readonly state: typeof RequestAttemptState.Reserved })
  | (RequestAttemptIdentity & { readonly state: typeof RequestAttemptState.Awaiting; readonly receipt: string | null })
  | (RequestAttemptIdentity & { readonly state: typeof RequestAttemptState.Accepted; readonly receipt: string | null })
  | (RequestAttemptIdentity & { readonly state: typeof RequestAttemptState.Applied })
  | (RequestAttemptIdentity & { readonly state: typeof RequestAttemptState.Uncertain; readonly cause: RequestAttemptUncertainty; readonly receipt: string | null })
  | (RequestAttemptIdentity & { readonly state: typeof RequestAttemptState.Resolved; readonly resolution: RequestAttemptResolution });

export const RequestAttemptEventKind = {
  Reserve: "reserve",
  Write: "write",
  Receipt: "receipt",
  Release: "release",
  Accept: "accept",
  Apply: "apply",
  Uncertain: "uncertain",
  Resolve: "resolve",
  Terminate: "terminate",
} as const;
export type RequestAttemptEventKind = (typeof RequestAttemptEventKind)[keyof typeof RequestAttemptEventKind];

export type RequestAttemptEvent =
  | (RequestAttemptIdentity & { readonly kind: typeof RequestAttemptEventKind.Reserve })
  | (RequestAttemptIdentity & { readonly kind: typeof RequestAttemptEventKind.Write; readonly receipt?: string | null })
  | (RequestAttemptIdentity & { readonly kind: typeof RequestAttemptEventKind.Receipt; readonly receipt: string })
  | (RequestAttemptIdentity & { readonly kind: typeof RequestAttemptEventKind.Release })
  | (RequestAttemptIdentity & { readonly kind: typeof RequestAttemptEventKind.Accept; readonly receipt?: string | null })
  | (RequestAttemptIdentity & { readonly kind: typeof RequestAttemptEventKind.Apply })
  | (RequestAttemptIdentity & { readonly kind: typeof RequestAttemptEventKind.Uncertain; readonly cause: RequestAttemptUncertainty })
  | (RequestAttemptIdentity & { readonly kind: typeof RequestAttemptEventKind.Resolve; readonly resolution: RequestAttemptResolution })
  | (RequestAttemptIdentity & { readonly kind: typeof RequestAttemptEventKind.Terminate; readonly cause: RequestAttemptUncertainty });

function attemptReceipt(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function isUncertaintyCause(value: unknown): value is RequestAttemptUncertainty {
  return value === RequestAttemptUncertainty.Crash
    || value === RequestAttemptUncertainty.AmbiguousWrite
    || value === RequestAttemptUncertainty.Deadline
    || value === RequestAttemptUncertainty.TerminalExit;
}

function isAttemptResolution(value: unknown): value is RequestAttemptResolution {
  return value === RequestAttemptResolution.Dismissed || value === RequestAttemptResolution.Resent;
}

function attemptIdentityOf(attempt: RequestAttemptIdentity): RequestAttemptIdentity {
  return { sessionId: attempt.sessionId, requestId: attempt.requestId, turnId: attempt.turnId, attemptId: attempt.attemptId, owner: attempt.owner };
}

function validAttemptIdentity(event: RequestAttemptIdentity): boolean {
  return [event.sessionId, event.requestId, event.turnId, event.attemptId, event.owner].every(
    (part) => typeof part === "string" && part.length > 0,
  );
}

function sameAttemptIdentity(attempt: RequestAttemptIdentity, event: RequestAttemptIdentity): boolean {
  return attempt.sessionId === event.sessionId
    && attempt.requestId === event.requestId
    && attempt.turnId === event.turnId
    && attempt.attemptId === event.attemptId
    && attempt.owner === event.owner;
}

export function requestAttemptStep(attempt: RequestAttempt, event: RequestAttemptEvent): RequestAttempt | null {
  if (event.kind === RequestAttemptEventKind.Reserve) {
    if (attempt.state !== RequestAttemptState.None || !validAttemptIdentity(event)) {
      return null;
    }
    return { state: RequestAttemptState.Reserved, ...attemptIdentityOf(event) };
  }
  if (attempt.state === RequestAttemptState.None || !sameAttemptIdentity(attempt, event)) {
    return null;
  }
  switch (event.kind) {
    case RequestAttemptEventKind.Write:
      return attempt.state === RequestAttemptState.Reserved
        ? { state: RequestAttemptState.Awaiting, ...attemptIdentityOf(attempt), receipt: attemptReceipt(event.receipt) }
        : null;
    case RequestAttemptEventKind.Receipt: {
      const receipt = attemptReceipt(event.receipt);
      return attempt.state === RequestAttemptState.Awaiting && attempt.receipt === null && receipt !== null
        ? { ...attempt, receipt }
        : null;
    }
    case RequestAttemptEventKind.Release:
      return attempt.state === RequestAttemptState.Reserved || attempt.state === RequestAttemptState.Awaiting
        ? { state: RequestAttemptState.None }
        : null;
    case RequestAttemptEventKind.Accept: {
      if (attempt.state !== RequestAttemptState.Awaiting) {
        return null;
      }
      return {
        state: RequestAttemptState.Accepted,
        ...attemptIdentityOf(attempt),
        receipt: attemptReceipt(event.receipt) ?? attempt.receipt,
      };
    }
    case RequestAttemptEventKind.Apply:
      return attempt.state === RequestAttemptState.Accepted
        ? { state: RequestAttemptState.Applied, ...attemptIdentityOf(attempt) }
        : null;
    case RequestAttemptEventKind.Uncertain:
      if (attempt.state !== RequestAttemptState.Reserved && attempt.state !== RequestAttemptState.Awaiting) {
        return null;
      }
      if (!isUncertaintyCause(event.cause)) {
        return null;
      }
      return {
        state: RequestAttemptState.Uncertain,
        ...attemptIdentityOf(attempt),
        cause: event.cause,
        receipt: attempt.state === RequestAttemptState.Awaiting ? attempt.receipt : null,
      };
    case RequestAttemptEventKind.Resolve:
      if (attempt.state !== RequestAttemptState.Uncertain || !isAttemptResolution(event.resolution)) {
        return null;
      }
      return { state: RequestAttemptState.Resolved, ...attemptIdentityOf(attempt), resolution: event.resolution };
    case RequestAttemptEventKind.Terminate:
      if (
        attempt.state !== RequestAttemptState.Reserved &&
        attempt.state !== RequestAttemptState.Awaiting &&
        attempt.state !== RequestAttemptState.Accepted &&
        attempt.state !== RequestAttemptState.Applied
      ) {
        return null;
      }
      if (!isUncertaintyCause(event.cause)) {
        return null;
      }
      return {
        state: RequestAttemptState.Uncertain,
        ...attemptIdentityOf(attempt),
        cause: event.cause,
        receipt: attempt.state === RequestAttemptState.Awaiting || attempt.state === RequestAttemptState.Accepted ? attempt.receipt : null,
      };
    default:
      return assertNever(event);
  }
}

function isAttemptObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAttemptIdentity(value: Record<string, unknown>): RequestAttemptIdentity | null {
  const { sessionId, requestId, turnId, attemptId, owner } = value;
  if (
    typeof sessionId !== "string" || sessionId.length === 0 ||
    typeof requestId !== "string" || requestId.length === 0 ||
    typeof turnId !== "string" || turnId.length === 0 ||
    typeof attemptId !== "string" || attemptId.length === 0 ||
    typeof owner !== "string" || owner.length === 0
  ) {
    return null;
  }
  return { sessionId, requestId, turnId, attemptId, owner };
}

function parseAttemptReceipt(value: unknown): string | null | undefined {
  if (value === null) {
    return null;
  }
  return attemptReceipt(value) ?? undefined;
}

function parseRequestAttemptValue(value: unknown): RequestAttempt | null {
  if (!isAttemptObject(value)) {
    return null;
  }
  if (value.state === RequestAttemptState.None) {
    return { state: RequestAttemptState.None };
  }
  const identity = parseAttemptIdentity(value);
  if (identity === null) {
    return null;
  }
  switch (value.state) {
    case RequestAttemptState.Reserved:
      return { state: RequestAttemptState.Reserved, ...identity };
    case RequestAttemptState.Awaiting: {
      const receipt = parseAttemptReceipt(value.receipt);
      return receipt === undefined ? null : { state: RequestAttemptState.Awaiting, ...identity, receipt };
    }
    case RequestAttemptState.Accepted: {
      const receipt = parseAttemptReceipt(value.receipt);
      return receipt === undefined ? null : { state: RequestAttemptState.Accepted, ...identity, receipt };
    }
    case RequestAttemptState.Applied:
      return { state: RequestAttemptState.Applied, ...identity };
    case RequestAttemptState.Uncertain: {
      const receipt = parseAttemptReceipt(value.receipt);
      if (receipt === undefined || !isUncertaintyCause(value.cause)) {
        return null;
      }
      return { state: RequestAttemptState.Uncertain, ...identity, cause: value.cause, receipt };
    }
    case RequestAttemptState.Resolved:
      return isAttemptResolution(value.resolution)
        ? { state: RequestAttemptState.Resolved, ...identity, resolution: value.resolution }
        : null;
    default:
      return null;
  }
}

export function requestAttempt(request: Pick<SessionRequest, "options">): RequestAttempt {
  if (!Object.prototype.hasOwnProperty.call(request.options, REQUEST_ATTEMPT)) {
    return { state: RequestAttemptState.None };
  }
  const parsed = parseRequestAttemptValue(request.options[REQUEST_ATTEMPT]);
  if (parsed === null) {
    throw new Error("Invalid request attempt metadata");
  }
  return parsed;
}

export function withRequestAttempt(options: Record<string, unknown>, attempt: RequestAttempt): Record<string, unknown> {
  const next = { ...options };
  if (attempt.state === RequestAttemptState.None) {
    delete next[REQUEST_ATTEMPT];
    return next;
  }
  next[REQUEST_ATTEMPT] = { ...attempt };
  return next;
}

export function attemptUnresolved(attempt: RequestAttempt): boolean {
  switch (attempt.state) {
    case RequestAttemptState.Reserved:
    case RequestAttemptState.Awaiting:
    case RequestAttemptState.Accepted:
    case RequestAttemptState.Uncertain:
      return true;
    case RequestAttemptState.None:
    case RequestAttemptState.Applied:
    case RequestAttemptState.Resolved:
      return false;
    default:
      return assertNever(attempt);
  }
}

/** True while a request has a durable attempt that must not be dispatched or drained again. Invalid metadata fails closed. */
export function requestHasUnresolvedAttempt(request: Pick<SessionRequest, "options">): boolean {
  try {
    return attemptUnresolved(requestAttempt(request));
  } catch {
    return true;
  }
}

export function recoverRequestAttempt(request: Pick<SessionRequest, "state" | "options">): RequestAttempt {
  const attempt = requestAttempt(request);
  if (attempt.state === RequestAttemptState.None) {
    return attempt;
  }
  if (request.state === SessionRequestState.Applied) {
    return attempt.state === RequestAttemptState.Applied
      ? attempt
      : { state: RequestAttemptState.Applied, ...attemptIdentityOf(attempt) };
  }
  switch (attempt.state) {
    case RequestAttemptState.Reserved:
      return {
        state: RequestAttemptState.Uncertain,
        ...attemptIdentityOf(attempt),
        cause: RequestAttemptUncertainty.Crash,
        receipt: null,
      };
    case RequestAttemptState.Awaiting:
      return {
        state: RequestAttemptState.Uncertain,
        ...attemptIdentityOf(attempt),
        cause: RequestAttemptUncertainty.Crash,
        receipt: attempt.receipt,
      };
    case RequestAttemptState.Accepted:
    case RequestAttemptState.Uncertain:
    case RequestAttemptState.Resolved:
      return attempt;
    case RequestAttemptState.Applied:
      return {
        state: RequestAttemptState.Uncertain,
        ...attemptIdentityOf(attempt),
        cause: RequestAttemptUncertainty.Crash,
        receipt: null,
      };
    default:
      return assertNever(attempt);
  }
}

/**
 * Reconciles a request attempt when its turn has ended and can no longer apply ordered input.
 * Committed application is preserved; an unresolved attempt (including an accepted one whose
 * ControlApplied never committed) becomes Uncertain with the given cause and keeps its receipt.
 */
export function reconcileTerminalRequestAttempt(
  request: Pick<SessionRequest, "state" | "options">,
  cause: RequestAttemptUncertainty,
): RequestAttempt {
  const attempt = requestAttempt(request);
  if (attempt.state === RequestAttemptState.None) {
    return attempt;
  }
  if (request.state === SessionRequestState.Applied) {
    return attempt.state === RequestAttemptState.Applied
      ? attempt
      : { state: RequestAttemptState.Applied, ...attemptIdentityOf(attempt) };
  }
  const next = requestAttemptStep(attempt, {
    kind: RequestAttemptEventKind.Terminate,
    ...attemptIdentityOf(attempt),
    cause,
  });
  return next ?? attempt;
}
