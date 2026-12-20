export const SessionPhase = { Idle: "idle", Listening: "listening", Stopping: "stopping", Error: "error" } as const;
export type SessionPhase = (typeof SessionPhase)[keyof typeof SessionPhase];

export type SessionState =
  | { readonly phase: typeof SessionPhase.Idle }
  | { readonly phase: typeof SessionPhase.Listening; readonly sessionId: string; readonly run: number }
  | { readonly phase: typeof SessionPhase.Stopping; readonly sessionId: string; readonly run: number }
  | { readonly phase: typeof SessionPhase.Error; readonly sessionId: string; readonly run: number; readonly code: string };

export const SessionEventKind = { Start: "start", Stop: "stop", Cancel: "cancel", Fail: "fail", Done: "done", Clear: "clear" } as const;
const K = SessionEventKind;

export type SessionEvent =
  | { readonly kind: typeof K.Start; readonly sessionId: string; readonly run: number }
  | { readonly kind: typeof K.Stop | typeof K.Cancel | typeof K.Done | typeof K.Clear; readonly sessionId: string }
  | { readonly kind: typeof K.Fail; readonly sessionId: string; readonly code: string };

export const idleSession: SessionState = { phase: SessionPhase.Idle };

export const isBusy = (state: SessionState): boolean => state.phase === SessionPhase.Listening || state.phase === SessionPhase.Stopping;

export function reduceSession(state: SessionState, event: SessionEvent): SessionState {
  if (event.kind !== K.Start && state.phase !== SessionPhase.Idle && event.sessionId !== state.sessionId) {
    return state;
  }
  switch (event.kind) {
    case K.Start:
      return state.phase === SessionPhase.Idle || state.phase === SessionPhase.Error ? { phase: SessionPhase.Listening, sessionId: event.sessionId, run: event.run } : state;
    case K.Stop:
      return state.phase === SessionPhase.Listening ? { phase: SessionPhase.Stopping, sessionId: state.sessionId, run: state.run } : state;
    case K.Cancel:
      return state.phase === SessionPhase.Listening || state.phase === SessionPhase.Stopping ? idleSession : state;
    case K.Done:
      return state.phase === SessionPhase.Stopping ? idleSession : state;
    case K.Fail:
      return state.phase === SessionPhase.Listening || state.phase === SessionPhase.Stopping ? { phase: SessionPhase.Error, sessionId: state.sessionId, run: state.run, code: event.code } : state;
    case K.Clear:
      return state.phase === SessionPhase.Error ? idleSession : state;
  }
}
