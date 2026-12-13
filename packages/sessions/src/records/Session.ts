import { assertNever, newId } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * `Session` and `SessionType`: a conversation, and the kind it is (chat, goal, scheduled, evaluation).
 *
 * The tenant of a deployment with one client, which never names one. A service for many clients names each (its
 * connection's): every listing is scoped by it (`Visibility.tenant`), and so is every idempotency key.
 */
export const DEFAULT_TENANT = "default";

export const SessionState = {
  /** A turn is running, or one can start. */
  Active: "active",
  /** A turn waits on a person or a tool. */
  Suspended: "suspended",
  /** Refuses new turns. */
  Closed: "closed",
} as const;
export type SessionState = (typeof SessionState)[keyof typeof SessionState];
/** Every session state, in the enum's order. */
export const SESSION_STATES: readonly SessionState[] = Object.values(SessionState);

/**
 * What can happen to a session's state, as one table (`sessionStep`): `suspended` is the copy of "the current turn waits",
 * written when the turn suspends and when it is resumed, answered or canceled; `closed` is a person's word. A state is never
 * assigned by hand: the repository writes the move as one conditional `UPDATE ... WHERE state IN (sessionSources(event))`.
 */
export const SessionMoveKind = {
  /** `active` to `suspended`: the current turn waits for a person or a tool. */
  Suspend: "suspend",
  /** `suspended` to `active`: the wait is over (answered, canceled, expired, redirected). */
  Resume: "resume",
  /** `active` to `closed`: refused while a turn waits (`suspended`). */
  Close: "close",
  /** `closed` to `active`. */
  Reopen: "reopen",
} as const;
export type SessionMoveKind = (typeof SessionMoveKind)[keyof typeof SessionMoveKind];

/** Where `event` takes a session in `state`; null when the rule refuses it. */
export function sessionStep(state: SessionState, event: SessionMoveKind): SessionState | null {
  switch (event) {
    case SessionMoveKind.Suspend:
      return state === SessionState.Active ? SessionState.Suspended : null;
    case SessionMoveKind.Resume:
      return state === SessionState.Suspended ? SessionState.Active : null;
    case SessionMoveKind.Close:
      return state === SessionState.Active ? SessionState.Closed : null;
    case SessionMoveKind.Reopen:
      return state === SessionState.Closed ? SessionState.Active : null;
    default:
      return assertNever(event);
  }
}

/** The states `event` can start from, read off `sessionStep`. */
export function sessionSources(event: SessionMoveKind): readonly SessionState[] {
  return SESSION_STATES.filter((state) => sessionStep(state, event) !== null);
}

/** The state `event` leaves a session in. */
export function sessionTarget(event: SessionMoveKind): SessionState {
  const target = sessionStep(sessionSources(event)[0]!, event);
  return target ?? assertNever(event as never);
}


export type SessionType = {
  /** chat, goal, scheduled, evaluation */
  code: string;
  name: string;
  description: string | null;
  active: boolean;
  /**
   * The tenant that made it (a service's `session_types.create`), the only one that may change or delete it; null: a
   * shared type (a service's catalogue, a client's sync, a controller's own), changed only the way it was made.
   */
  ownerTenant: string | null;
};

export function newSessionType(init: Init<SessionType, "code" | "name">): SessionType {
  return { description: null, active: true, ownerTenant: null, ...init };
}

export type Session = {
  /** The client's name for the agent this session is with: opaque, never parsed here. */
  agentRef: string;
  sessionType: string;
  ownerId: string;
  /** The client the session belongs to. */
  tenant: string;
  id: string;
  activeTimelineId: string | null;
  title: string | null;
  /** The run (`session_operation_runs`) that set the title: a model's, or a person's rename; null while untitled. */
  titleRunId: string | null;
  state: SessionState;
  forkedFromSessionId: string | null;
  forkedFromTurnId: string | null;
  /**
   * Where the session came from, in words the package does not interpret: `manual`, a cron, an event, a client's job
   * that started it. `parent*` is lineage (a session that started this one), not integrity: nothing enforces it.
   */
  trigger: string;
  /** e.g. `rootly:incident_opened` */
  source: string | null;
  parentSessionId: string | null;
  parentTurnId: string | null;
  /** A sub-agent's session: the lead's tool call (its `callId`) that started it. */
  parentCallId: string | null;
  /** One session per (trigger, source, key): an event delivered twice makes one run. */
  idempotencyKey: string | null;
  /** The client's data (a team, a cost centre): never read here. */
  labels: Record<string, string>;
  /**
   * The client's name for the team the session runs for: opaque, never parsed. Set at creation and kept by a fork or a
   * branch; only a backfill (`assign_session_teams`) sets it later, and only where it is null. Copied onto every fact.
   */
  teamRef: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
};

export function newSession(init: Init<Session, "agentRef" | "sessionType" | "ownerId">): Session {
  return {
    tenant: DEFAULT_TENANT,
    id: newId(),
    activeTimelineId: null,
    title: null,
    titleRunId: null,
    state: SessionState.Active,
    forkedFromSessionId: null,
    forkedFromTurnId: null,
    trigger: "manual",
    source: null,
    parentSessionId: null,
    parentTurnId: null,
    parentCallId: null,
    idempotencyKey: null,
    labels: {},
    teamRef: null,
    createdAt: null,
    updatedAt: null,
    ...init,
  };
}
