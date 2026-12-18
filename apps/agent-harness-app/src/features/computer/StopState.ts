import { ComputerConsentState, ComputerGrantMode, ComputerTargetPhase, ComputerTargetReason } from "@agent-harness/protocol/ComputerAutomation";

/** The grant the stop control stops: the part of the `computer.status` grant it needs. */
export interface StopGrant { readonly id: string; readonly sessionId: string; readonly revision: number; readonly mode: (typeof ComputerGrantMode)[keyof typeof ComputerGrantMode] }
export interface StopTarget { readonly id: string; readonly phase: string; readonly reason?: string }
export interface StopStatus { readonly grant: (StopGrant & { readonly state: string }) | null; readonly target: StopTarget | null }

export const ComputerStopPhase = { Idle: "idle", Active: "active", AwaitingPerson: "awaiting_person", Revoking: "revoking", RevokeFailed: "revoke_failed" } as const;
export type ComputerStopPhase = (typeof ComputerStopPhase)[keyof typeof ComputerStopPhase];

/** One state: what the stop control is doing, with the data of that state only. */
export type ComputerStopState =
  | { readonly phase: typeof ComputerStopPhase.Idle }
  | { readonly phase: typeof ComputerStopPhase.Active; readonly grant: StopGrant }
  | { readonly phase: typeof ComputerStopPhase.AwaitingPerson; readonly grant: StopGrant; readonly targetId: string; readonly reason: string }
  | { readonly phase: typeof ComputerStopPhase.Revoking; readonly grant: StopGrant }
  | { readonly phase: typeof ComputerStopPhase.RevokeFailed; readonly grant: StopGrant };

export const ComputerStopEventKind = { Observed: "observed", StopRequested: "stop_requested", Revoked: "revoked", RevokeFailed: "revoke_failed" } as const;
export type ComputerStopEvent =
  | { readonly kind: typeof ComputerStopEventKind.Observed; readonly status: StopStatus | null }
  | { readonly kind: typeof ComputerStopEventKind.StopRequested }
  | { readonly kind: typeof ComputerStopEventKind.Revoked }
  | { readonly kind: typeof ComputerStopEventKind.RevokeFailed };

export const IDLE_STOP_STATE: ComputerStopState = { phase: ComputerStopPhase.Idle };

const grantOf = (status: StopStatus | null): StopGrant | null => {
  const g = status?.grant;
  return g && g.state === ComputerConsentState.Approved ? { id: g.id, sessionId: g.sessionId, revision: g.revision, mode: g.mode } : null;
};

/** What a status shows when nothing is being revoked. */
const shown = (status: StopStatus, grant: StopGrant): ComputerStopState =>
  status.target?.phase === ComputerTargetPhase.AwaitingPerson
    ? { phase: ComputerStopPhase.AwaitingPerson, grant, targetId: status.target.id, reason: status.target.reason ?? ComputerTargetReason.UserTakeover }
    : { phase: ComputerStopPhase.Active, grant };

/** The one transition function. An event that is not legal in a state leaves it as it is (a stale event). */
export function nextComputerStopState(state: ComputerStopState, event: ComputerStopEvent): ComputerStopState {
  switch (event.kind) {
    case ComputerStopEventKind.Observed: {
      const grant = grantOf(event.status);
      if (grant === null) return IDLE_STOP_STATE;
      if (state.phase === ComputerStopPhase.Revoking) return { phase: ComputerStopPhase.Revoking, grant };
      return shown(event.status!, grant);
    }
    case ComputerStopEventKind.StopRequested:
      return state.phase === ComputerStopPhase.Active || state.phase === ComputerStopPhase.AwaitingPerson || state.phase === ComputerStopPhase.RevokeFailed
        ? { phase: ComputerStopPhase.Revoking, grant: state.grant } : state;
    case ComputerStopEventKind.Revoked:
      return state.phase === ComputerStopPhase.Revoking ? IDLE_STOP_STATE : state;
    case ComputerStopEventKind.RevokeFailed:
      return state.phase === ComputerStopPhase.Revoking ? { phase: ComputerStopPhase.RevokeFailed, grant: state.grant } : state;
  }
}

/** What the control shows and offers, derived from the state. */
export const stopVisible = (state: ComputerStopState): boolean => state.phase !== ComputerStopPhase.Idle;
export const canStop = (state: ComputerStopState): boolean => state.phase === ComputerStopPhase.Active || state.phase === ComputerStopPhase.AwaitingPerson || state.phase === ComputerStopPhase.RevokeFailed;
export const canResume = (state: ComputerStopState): boolean => state.phase === ComputerStopPhase.AwaitingPerson;

/** The first status with an approved grant: the one the control shows (one granted window). */
export const firstActiveStatus = (statuses: readonly (StopStatus | undefined)[]): StopStatus | null => statuses.find((s) => grantOf(s ?? null) !== null) ?? null;
