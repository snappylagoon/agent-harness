import { newId } from "@agent-harness/core/Authoring";
import { assertNever } from "@agent-harness/protocol/Never";
import type { Init } from "./Init";

export const DEFAULT_TENANT = "default";

export const SessionState = {
  Active: "active",
  Suspended: "suspended",
  Closed: "closed",
} as const;
export type SessionState = (typeof SessionState)[keyof typeof SessionState];
export const SESSION_STATES: readonly SessionState[] = Object.values(SessionState);

export const SessionMoveKind = {
  Suspend: "suspend",
  Resume: "resume",
  Close: "close",
  Reopen: "reopen",
} as const;
export type SessionMoveKind = (typeof SessionMoveKind)[keyof typeof SessionMoveKind];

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

export function sessionSources(event: SessionMoveKind): readonly SessionState[] {
  return SESSION_STATES.filter((state) => sessionStep(state, event) !== null);
}

export function sessionTarget(event: SessionMoveKind): SessionState {
  const target = sessionStep(sessionSources(event)[0]!, event);
  return target ?? assertNever(event as never);
}


export type SessionType = {
  code: string;
  name: string;
  description: string | null;
  active: boolean;
  ownerTenant: string | null;
};

export function newSessionType(init: Init<SessionType, "code" | "name">): SessionType {
  return { description: null, active: true, ownerTenant: null, ...init };
}

export type Session = {
  agentRef: string;
  sessionType: string;
  ownerId: string;
  tenant: string;
  id: string;
  activeTimelineId: string | null;
  title: string | null;
  titleRunId: string | null;
  state: SessionState;
  forkedFromSessionId: string | null;
  forkedFromTurnId: string | null;
  trigger: string;
  source: string | null;
  parentSessionId: string | null;
  parentTurnId: string | null;
  parentCallId: string | null;
  idempotencyKey: string | null;
  labels: Record<string, string>;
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
