/**
 * The dictation session machine of the host: one session at a time. `run` is the client's counter, echoed on every event.
 *
 * | phase \ event | Start | Stop | Cancel | Fail | Done | Clear |
 * |---|---|---|---|---|---|---|
 * | Idle | Listening | . | . | . | . | . |
 * | Listening | busy | Stopping | Idle | Error | . | . |
 * | Stopping | busy | . | Idle | Error | Idle | . |
 * | Error | Listening | . | . | . | . | Idle |
 *
 * `busy` is a refusal (`speech_session_busy`), not a transition: the state stays. Error is the closed session that failed; it does not block
 * the next Start. Unlisted pairs return the same object.
 */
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

/** Whether `Start` would be refused as busy. */
export const isBusy = (state: SessionState): boolean => state.phase === SessionPhase.Listening || state.phase === SessionPhase.Stopping;

export function reduceSession(state: SessionState, event: SessionEvent): SessionState {
  // an event about another session than the current one is stale (except Start)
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
