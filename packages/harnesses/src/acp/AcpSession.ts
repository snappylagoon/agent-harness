/**
 * The `AcpSession` machine: the life of one ACP agent process as seen by the client.
 *
 * One pure reducer, `reduceAcpSession(state, event)`, owns every transition. It returns the next state and an
 * `effect`: what the owner (`AcpClient`) must do about the event. Derived facts (`canPrompt`, `canCancel`) are
 * functions of the state, never stored flags.
 *
 * | From          | Event                       | To                                  | Effect            |
 * |---------------|-----------------------------|-------------------------------------|-------------------|
 * | starting      | spawned                     | starting                            | none              |
 * | starting      | initialize_ok               | initialized                         | none              |
 * | initialized   | authenticate_ok             | authenticated                       | none              |
 * | initialized   | authenticate_refused        | closed (AiErrorCode.AuthRequired)   | kill_process      |
 * | authenticated | session_ready               | idle                                | none              |
 * | idle          | turn_start                  | prompting                           | none              |
 * | prompting     | update (same turn)          | prompting                           | emit_update       |
 * | prompting     | permission_request (same)   | prompting                           | ask_permission    |
 * | prompting     | stop_reason (same turn)     | idle                                | turn_ended        |
 * | prompting     | cancel_requested (same)     | prompting, cancelRequested          | send_cancel       |
 * | prompting     | cancel_confirmed (same)     | idle                                | turn_ended        |
 * | prompting     | cancel_timeout (cancelling) | closing                             | kill_process      |
 * | any live      | close_requested             | closing                             | kill_process      |
 * | any live      | process_exit                | closed                              | turn_lost if prompting |
 * | closing       | process_exit                | closed                              | none              |
 * | closed        | anything                    | closed (unchanged)                  | dropped           |
 *
 * A stale event (an update after `closed`, or for an older turn id) is dropped: state unchanged, effect `dropped`.
 * A permission request that cannot be asked (not prompting, or an older turn) is answered `cancelled`: `reject_permission`.
 */
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AcpStopReason } from "@agent-harness/acp";

export const AcpSessionPhase = {
  Starting: "starting",
  Initialized: "initialized",
  Authenticated: "authenticated",
  Idle: "idle",
  Prompting: "prompting",
  Closing: "closing",
  Closed: "closed",
} as const;
export type AcpSessionPhase = (typeof AcpSessionPhase)[keyof typeof AcpSessionPhase];

export type AcpSessionState =
  | { readonly phase: typeof AcpSessionPhase.Starting }
  | { readonly phase: typeof AcpSessionPhase.Initialized }
  | { readonly phase: typeof AcpSessionPhase.Authenticated }
  | { readonly phase: typeof AcpSessionPhase.Idle; readonly sessionId: string }
  | {
      readonly phase: typeof AcpSessionPhase.Prompting;
      readonly sessionId: string;
      readonly turnId: string;
      /** The cancel notification was sent; the agent has not confirmed yet. */
      readonly cancelRequested: boolean;
    }
  | { readonly phase: typeof AcpSessionPhase.Closing; readonly reason: string }
  | { readonly phase: typeof AcpSessionPhase.Closed; readonly reason: string; readonly code: AiErrorCode | null };

export const AcpSessionEventKind = {
  Spawned: "spawned",
  InitializeOk: "initialize_ok",
  AuthenticateOk: "authenticate_ok",
  AuthenticateRefused: "authenticate_refused",
  SessionReady: "session_ready",
  TurnStart: "turn_start",
  Update: "update",
  PermissionRequest: "permission_request",
  StopReason: "stop_reason",
  CancelRequested: "cancel_requested",
  CancelConfirmed: "cancel_confirmed",
  CancelTimeout: "cancel_timeout",
  CloseRequested: "close_requested",
  ProcessExit: "process_exit",
} as const;
export type AcpSessionEventKind = (typeof AcpSessionEventKind)[keyof typeof AcpSessionEventKind];

type K = typeof AcpSessionEventKind;
export type AcpSessionEvent =
  | { readonly kind: K["Spawned"] }
  | { readonly kind: K["InitializeOk"] }
  | { readonly kind: K["AuthenticateOk"] }
  | { readonly kind: K["AuthenticateRefused"]; readonly message: string }
  | { readonly kind: K["SessionReady"]; readonly sessionId: string }
  | { readonly kind: K["TurnStart"]; readonly turnId: string }
  | { readonly kind: K["Update"]; readonly turnId: string }
  | { readonly kind: K["PermissionRequest"]; readonly turnId: string }
  | { readonly kind: K["StopReason"]; readonly turnId: string; readonly stopReason: AcpStopReason }
  | { readonly kind: K["CancelRequested"]; readonly turnId: string }
  | { readonly kind: K["CancelConfirmed"]; readonly turnId: string }
  | { readonly kind: K["CancelTimeout"]; readonly turnId: string }
  | { readonly kind: K["CloseRequested"]; readonly reason: string }
  | { readonly kind: K["ProcessExit"]; readonly reason: string };

export const AcpEffectKind = {
  None: "none",
  Dropped: "dropped",
  EmitUpdate: "emit_update",
  AskPermission: "ask_permission",
  RejectPermission: "reject_permission",
  SendCancel: "send_cancel",
  TurnEnded: "turn_ended",
  TurnLost: "turn_lost",
  KillProcess: "kill_process",
} as const;
export type AcpEffectKind = (typeof AcpEffectKind)[keyof typeof AcpEffectKind];

export type AcpEffect =
  | { readonly kind: typeof AcpEffectKind.None }
  | { readonly kind: typeof AcpEffectKind.Dropped }
  | { readonly kind: typeof AcpEffectKind.EmitUpdate }
  | { readonly kind: typeof AcpEffectKind.AskPermission }
  | { readonly kind: typeof AcpEffectKind.RejectPermission }
  | { readonly kind: typeof AcpEffectKind.SendCancel }
  | { readonly kind: typeof AcpEffectKind.TurnEnded; readonly stopReason: AcpStopReason }
  | { readonly kind: typeof AcpEffectKind.TurnLost; readonly reason: string }
  | { readonly kind: typeof AcpEffectKind.KillProcess };

export interface AcpSessionStep {
  readonly state: AcpSessionState;
  readonly effect: AcpEffect;
}

export const INITIAL_ACP_SESSION: AcpSessionState = { phase: AcpSessionPhase.Starting };

const NONE: AcpEffect = { kind: AcpEffectKind.None };
const DROPPED: AcpEffect = { kind: AcpEffectKind.Dropped };

/** Derived: a prompt may start. */
export function canPrompt(state: AcpSessionState): boolean {
  return state.phase === AcpSessionPhase.Idle;
}

/** Derived: a cancel may be sent (a turn runs and no cancel is pending). */
export function canCancel(state: AcpSessionState): boolean {
  return state.phase === AcpSessionPhase.Prompting && !state.cancelRequested;
}

/** Derived: nothing more happens in this session. */
export function isAcpSessionOver(state: AcpSessionState): boolean {
  return state.phase === AcpSessionPhase.Closed;
}

const stay = (state: AcpSessionState, effect: AcpEffect = DROPPED): AcpSessionStep => ({ state, effect });

export function reduceAcpSession(state: AcpSessionState, event: AcpSessionEvent): AcpSessionStep {
  if (state.phase === AcpSessionPhase.Closed) {
    return stay(state);
  }
  switch (event.kind) {
    case AcpSessionEventKind.Spawned:
      return stay(state, state.phase === AcpSessionPhase.Starting ? NONE : DROPPED);
    case AcpSessionEventKind.InitializeOk:
      return state.phase === AcpSessionPhase.Starting ? stay({ phase: AcpSessionPhase.Initialized }, NONE) : stay(state);
    case AcpSessionEventKind.AuthenticateOk:
      return state.phase === AcpSessionPhase.Initialized ? stay({ phase: AcpSessionPhase.Authenticated }, NONE) : stay(state);
    case AcpSessionEventKind.AuthenticateRefused:
      return state.phase === AcpSessionPhase.Initialized
        ? stay({ phase: AcpSessionPhase.Closed, reason: event.message, code: AiErrorCode.AuthRequired }, { kind: AcpEffectKind.KillProcess })
        : stay(state);
    case AcpSessionEventKind.SessionReady:
      return state.phase === AcpSessionPhase.Authenticated
        ? stay({ phase: AcpSessionPhase.Idle, sessionId: event.sessionId }, NONE)
        : stay(state);
    case AcpSessionEventKind.TurnStart:
      return state.phase === AcpSessionPhase.Idle
        ? stay({ phase: AcpSessionPhase.Prompting, sessionId: state.sessionId, turnId: event.turnId, cancelRequested: false }, NONE)
        : stay(state);
    case AcpSessionEventKind.Update:
      return isCurrentTurn(state, event.turnId) ? stay(state, { kind: AcpEffectKind.EmitUpdate }) : stay(state);
    case AcpSessionEventKind.PermissionRequest:
      return isCurrentTurn(state, event.turnId)
        ? stay(state, { kind: AcpEffectKind.AskPermission })
        : stay(state, { kind: AcpEffectKind.RejectPermission });
    case AcpSessionEventKind.StopReason:
      return isCurrentTurn(state, event.turnId)
        ? stay({ phase: AcpSessionPhase.Idle, sessionId: state.sessionId }, { kind: AcpEffectKind.TurnEnded, stopReason: event.stopReason })
        : stay(state);
    case AcpSessionEventKind.CancelRequested:
      return isCurrentTurn(state, event.turnId) && !state.cancelRequested
        ? stay({ ...state, cancelRequested: true }, { kind: AcpEffectKind.SendCancel })
        : stay(state);
    case AcpSessionEventKind.CancelConfirmed:
      return isCurrentTurn(state, event.turnId)
        ? stay({ phase: AcpSessionPhase.Idle, sessionId: state.sessionId }, { kind: AcpEffectKind.TurnEnded, stopReason: AcpStopReason.Cancelled })
        : stay(state);
    case AcpSessionEventKind.CancelTimeout:
      return isCurrentTurn(state, event.turnId) && state.cancelRequested
        ? stay({ phase: AcpSessionPhase.Closing, reason: "the agent did not confirm the cancel in time" }, { kind: AcpEffectKind.KillProcess })
        : stay(state);
    case AcpSessionEventKind.CloseRequested:
      return state.phase === AcpSessionPhase.Closing
        ? stay(state, NONE)
        : stay({ phase: AcpSessionPhase.Closing, reason: event.reason }, { kind: AcpEffectKind.KillProcess });
    case AcpSessionEventKind.ProcessExit: {
      const lost: AcpEffect =
        state.phase === AcpSessionPhase.Prompting ? { kind: AcpEffectKind.TurnLost, reason: event.reason } : NONE;
      const reason = state.phase === AcpSessionPhase.Closing ? state.reason : event.reason;
      return stay({ phase: AcpSessionPhase.Closed, reason, code: null }, lost);
    }
  }
}

function isCurrentTurn(
  state: AcpSessionState,
  turnId: string,
): state is Extract<AcpSessionState, { phase: typeof AcpSessionPhase.Prompting }> {
  return state.phase === AcpSessionPhase.Prompting && state.turnId === turnId;
}
