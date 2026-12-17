import { AcpStopReason, type AcpRequestPermissionOutcome, type AcpSessionUpdate, type AcpToolCallUpdateFields } from "@agent-harness/acp";
import type { AiTurnEnd } from "@agent-harness/agent/records/TurnEnd";
import { assertNever } from "@agent-harness/core";
import { permissionAnswerOf, type PermissionAnswer } from "./Constants.ts";
import { stopReasonOf, TurnEndResultKind, type TurnEndResult } from "./StopReason.ts";

/**
 * The `AcpAgentSession` machine: ONE pure reducer, `reduceSession(state, event) -> { state, effects }`. The host (the CLI
 * command, step a3) turns events from stdin, `turns.follow` and `approvals.watch` into `SessionEvent`s, runs the effects
 * and feeds the results back as events.
 *
 * | From | Event | To | Effects |
 * |---|---|---|---|
 * | idle | PromptReceived | prompting (turn not known yet) | StartTurn |
 * | prompting, waiting_permission, canceling | PromptReceived | same | RefusePrompt (the new request) |
 * | prompting | TurnStarted (first) | prompting (turnId set) | none |
 * | prompting, waiting_permission | FeedEvent (current turn) | same | SendUpdate per update |
 * | prompting | ApprovalRequested (current turn) | waiting_permission | RequestPermission |
 * | waiting_permission | ClientAnswered (the pending ask) | prompting | AnswerApproval |
 * | prompting, waiting_permission | CancelReceived | canceling | CancelTurn, and CancelPermissionRequest when waiting |
 * | prompting, waiting_permission | TurnEnded (a stop) | idle | AnswerPrompt (+ CancelPermissionRequest when waiting) |
 * | prompting, waiting_permission, canceling | TurnEnded `suspended` | same | none (a suspension is not an end) |
 * | canceling | TurnEnded (any end) | idle | AnswerPrompt `cancelled` |
 * | idle, prompting, waiting_permission, canceling | StdinClosed | closed | CancelTurn when a turn is open |
 * | closed | anything | closed | none |
 *
 * Dropped, with no effect and the state unchanged: an event of another turn than the current one (stale), an answer to an
 * ask that is not the pending one (unknown, or already answered), `CancelReceived` in idle (a notification: no error), a
 * feed, approval or answer event in canceling, and every event in closed.
 *
 * Race, cancel against completion: when the turn ended `completed` just as the cancel arrived, the state is already
 * canceling, so the prompt is answered `cancelled`. The client asked to cancel and gets the reason it expects.
 *
 * Contracts for the host: it sends `TurnStarted` before any event of that turn; while the state is waiting_permission it
 * holds a second `ApprovalRequested` until the first is answered (one pending ask at a time); a `CancelReceived` before
 * `TurnStarted` is remembered: `CancelTurn` goes out when the turn id arrives.
 */
export const AcpAgentPhase = {
  Idle: "idle",
  Prompting: "prompting",
  WaitingPermission: "waiting_permission",
  Canceling: "canceling",
  Closed: "closed",
} as const;
export type AcpAgentPhase = (typeof AcpAgentPhase)[keyof typeof AcpAgentPhase];

export type SessionState =
  | { readonly phase: typeof AcpAgentPhase.Idle }
  /** `turnId` is `null` until `turns.start` answered. */
  | { readonly phase: typeof AcpAgentPhase.Prompting; readonly turnId: string | null; readonly promptRequestId: string | number }
  | {
      readonly phase: typeof AcpAgentPhase.WaitingPermission;
      readonly turnId: string;
      readonly promptRequestId: string | number;
      readonly pendingAskId: string;
      readonly permissionRequestId: string | number;
    }
  | { readonly phase: typeof AcpAgentPhase.Canceling; readonly turnId: string | null; readonly promptRequestId: string | number }
  | { readonly phase: typeof AcpAgentPhase.Closed };

export const IDLE_STATE: SessionState = { phase: AcpAgentPhase.Idle };

export const SessionEventKind = {
  PromptReceived: "prompt_received",
  TurnStarted: "turn_started",
  FeedEvent: "feed_event",
  ApprovalRequested: "approval_requested",
  ClientAnswered: "client_answered",
  CancelReceived: "cancel_received",
  TurnEnded: "turn_ended",
  StdinClosed: "stdin_closed",
} as const;
export type SessionEventKind = (typeof SessionEventKind)[keyof typeof SessionEventKind];

type RequestId = string | number;

export type SessionEvent =
  | { readonly kind: typeof SessionEventKind.PromptReceived; readonly requestId: RequestId }
  | { readonly kind: typeof SessionEventKind.TurnStarted; readonly turnId: string }
  | { readonly kind: typeof SessionEventKind.FeedEvent; readonly turnId: string; readonly updates: readonly AcpSessionUpdate[] }
  | {
      readonly kind: typeof SessionEventKind.ApprovalRequested;
      readonly turnId: string;
      readonly askId: string;
      /** The JSON-RPC id the host chose for the `session/request_permission` request. */
      readonly permissionRequestId: RequestId;
      readonly toolCall: AcpToolCallUpdateFields;
    }
  | { readonly kind: typeof SessionEventKind.ClientAnswered; readonly askId: string; readonly outcome: AcpRequestPermissionOutcome }
  | { readonly kind: typeof SessionEventKind.CancelReceived }
  | { readonly kind: typeof SessionEventKind.TurnEnded; readonly turnId: string; readonly end: AiTurnEnd }
  | { readonly kind: typeof SessionEventKind.StdinClosed };

export const SessionEffectKind = {
  StartTurn: "start_turn",
  SendUpdate: "send_update",
  RequestPermission: "request_permission",
  CancelPermissionRequest: "cancel_permission_request",
  AnswerApproval: "answer_approval",
  CancelTurn: "cancel_turn",
  AnswerPrompt: "answer_prompt",
  RefusePrompt: "refuse_prompt",
} as const;
export type SessionEffectKind = (typeof SessionEffectKind)[keyof typeof SessionEffectKind];

/** How an open prompt is answered: a stop reason, or a JSON-RPC error. */
export type PromptAnswer =
  | { readonly kind: typeof TurnEndResultKind.Stop; readonly stopReason: AcpStopReason }
  | { readonly kind: typeof TurnEndResultKind.Error; readonly message: string };

export type SessionEffect =
  | { readonly kind: typeof SessionEffectKind.StartTurn; readonly promptRequestId: RequestId }
  | { readonly kind: typeof SessionEffectKind.SendUpdate; readonly update: AcpSessionUpdate }
  | {
      readonly kind: typeof SessionEffectKind.RequestPermission;
      readonly permissionRequestId: RequestId;
      readonly askId: string;
      readonly toolCall: AcpToolCallUpdateFields;
    }
  /** The agent cancels its own `session/request_permission` (`$/cancel_request`); the client then answers cancelled. */
  | { readonly kind: typeof SessionEffectKind.CancelPermissionRequest; readonly permissionRequestId: RequestId }
  | ({ readonly kind: typeof SessionEffectKind.AnswerApproval; readonly askId: string } & PermissionAnswer)
  | { readonly kind: typeof SessionEffectKind.CancelTurn; readonly turnId: string }
  | { readonly kind: typeof SessionEffectKind.AnswerPrompt; readonly requestId: RequestId; readonly answer: PromptAnswer }
  /** A second prompt while one is open: this request is answered with an error. */
  | { readonly kind: typeof SessionEffectKind.RefusePrompt; readonly requestId: RequestId; readonly message: string };

export type Reduction = { readonly state: SessionState; readonly effects: readonly SessionEffect[] };

export const PROMPT_OPEN_MESSAGE = "a prompt is already open in this session";

const DROP = (state: SessionState): Reduction => ({ state, effects: [] });
const to = (state: SessionState, ...effects: SessionEffect[]): Reduction => ({ state, effects });

export function reduceSession(state: SessionState, event: SessionEvent): Reduction {
  switch (state.phase) {
    case AcpAgentPhase.Closed:
      return DROP(state);
    case AcpAgentPhase.Idle:
      return fromIdle(state, event);
    case AcpAgentPhase.Prompting:
      return fromPrompting(state, event);
    case AcpAgentPhase.WaitingPermission:
      return fromWaiting(state, event);
    case AcpAgentPhase.Canceling:
      return fromCanceling(state, event);
    default:
      return assertNever(state);
  }
}

const CLOSED: SessionState = { phase: AcpAgentPhase.Closed };

function fromIdle(state: SessionState, event: SessionEvent): Reduction {
  switch (event.kind) {
    case SessionEventKind.PromptReceived:
      return to(
        { phase: AcpAgentPhase.Prompting, turnId: null, promptRequestId: event.requestId },
        { kind: SessionEffectKind.StartTurn, promptRequestId: event.requestId },
      );
    case SessionEventKind.StdinClosed:
      return to(CLOSED);
    case SessionEventKind.TurnStarted:
    case SessionEventKind.FeedEvent:
    case SessionEventKind.ApprovalRequested:
    case SessionEventKind.ClientAnswered:
    case SessionEventKind.CancelReceived:
    case SessionEventKind.TurnEnded:
      return DROP(state);
    default:
      return assertNever(event);
  }
}

const refuse = (state: SessionState, requestId: RequestId): Reduction =>
  to(state, { kind: SessionEffectKind.RefusePrompt, requestId, message: PROMPT_OPEN_MESSAGE });

const sendAll = (updates: readonly AcpSessionUpdate[]): SessionEffect[] =>
  updates.map((update) => ({ kind: SessionEffectKind.SendUpdate, update }));

const answerPrompt = (requestId: RequestId, result: Exclude<TurnEndResult, { kind: typeof TurnEndResultKind.Suspended }>): SessionEffect => ({
  kind: SessionEffectKind.AnswerPrompt,
  requestId,
  answer: result.kind === TurnEndResultKind.Stop ? { kind: TurnEndResultKind.Stop, stopReason: result.stopReason } : { kind: TurnEndResultKind.Error, message: result.message },
});

function fromPrompting(state: Extract<SessionState, { phase: typeof AcpAgentPhase.Prompting }>, event: SessionEvent): Reduction {
  switch (event.kind) {
    case SessionEventKind.PromptReceived:
      return refuse(state, event.requestId);
    case SessionEventKind.TurnStarted:
      return state.turnId === null ? to({ ...state, turnId: event.turnId }) : DROP(state);
    case SessionEventKind.FeedEvent:
      return event.turnId === state.turnId ? to(state, ...sendAll(event.updates)) : DROP(state);
    case SessionEventKind.ApprovalRequested:
      return event.turnId === state.turnId
        ? to(
            {
              phase: AcpAgentPhase.WaitingPermission,
              turnId: event.turnId,
              promptRequestId: state.promptRequestId,
              pendingAskId: event.askId,
              permissionRequestId: event.permissionRequestId,
            },
            { kind: SessionEffectKind.RequestPermission, permissionRequestId: event.permissionRequestId, askId: event.askId, toolCall: event.toolCall },
          )
        : DROP(state);
    case SessionEventKind.ClientAnswered:
      return DROP(state);
    case SessionEventKind.CancelReceived:
      return to(
        { phase: AcpAgentPhase.Canceling, turnId: state.turnId, promptRequestId: state.promptRequestId },
        ...(state.turnId === null ? [] : [{ kind: SessionEffectKind.CancelTurn, turnId: state.turnId } as const]),
      );
    case SessionEventKind.TurnEnded: {
      if (event.turnId !== state.turnId) {
        return DROP(state);
      }
      const result = stopReasonOf(event.end);
      return result.kind === TurnEndResultKind.Suspended ? DROP(state) : to(IDLE_STATE, answerPrompt(state.promptRequestId, result));
    }
    case SessionEventKind.StdinClosed:
      return to(CLOSED, ...(state.turnId === null ? [] : [{ kind: SessionEffectKind.CancelTurn, turnId: state.turnId } as const]));
    default:
      return assertNever(event);
  }
}

function fromWaiting(state: Extract<SessionState, { phase: typeof AcpAgentPhase.WaitingPermission }>, event: SessionEvent): Reduction {
  const cancelPermission: SessionEffect = { kind: SessionEffectKind.CancelPermissionRequest, permissionRequestId: state.permissionRequestId };
  switch (event.kind) {
    case SessionEventKind.PromptReceived:
      return refuse(state, event.requestId);
    case SessionEventKind.TurnStarted:
    case SessionEventKind.ApprovalRequested:
      return DROP(state);
    case SessionEventKind.FeedEvent:
      return event.turnId === state.turnId ? to(state, ...sendAll(event.updates)) : DROP(state);
    case SessionEventKind.ClientAnswered:
      return event.askId === state.pendingAskId
        ? to(
            { phase: AcpAgentPhase.Prompting, turnId: state.turnId, promptRequestId: state.promptRequestId },
            { kind: SessionEffectKind.AnswerApproval, askId: event.askId, ...permissionAnswerOf(event.outcome) },
          )
        : DROP(state);
    case SessionEventKind.CancelReceived:
      return to(
        { phase: AcpAgentPhase.Canceling, turnId: state.turnId, promptRequestId: state.promptRequestId },
        cancelPermission,
        { kind: SessionEffectKind.CancelTurn, turnId: state.turnId },
      );
    case SessionEventKind.TurnEnded: {
      if (event.turnId !== state.turnId) {
        return DROP(state);
      }
      const result = stopReasonOf(event.end);
      return result.kind === TurnEndResultKind.Suspended ? DROP(state) : to(IDLE_STATE, cancelPermission, answerPrompt(state.promptRequestId, result));
    }
    case SessionEventKind.StdinClosed:
      return to(CLOSED, { kind: SessionEffectKind.CancelTurn, turnId: state.turnId });
    default:
      return assertNever(event);
  }
}

function fromCanceling(state: Extract<SessionState, { phase: typeof AcpAgentPhase.Canceling }>, event: SessionEvent): Reduction {
  switch (event.kind) {
    case SessionEventKind.PromptReceived:
      return refuse(state, event.requestId);
    case SessionEventKind.TurnStarted:
      // the cancel came before the turn id: send it now
      return state.turnId === null ? to({ ...state, turnId: event.turnId }, { kind: SessionEffectKind.CancelTurn, turnId: event.turnId }) : DROP(state);
    case SessionEventKind.FeedEvent:
    case SessionEventKind.ApprovalRequested:
    case SessionEventKind.ClientAnswered:
    case SessionEventKind.CancelReceived:
      return DROP(state);
    case SessionEventKind.TurnEnded:
      if (event.turnId !== state.turnId) {
        return DROP(state);
      }
      // whatever the end was (a completion that raced the cancel too), the client asked to cancel: `cancelled`
      return stopReasonOf(event.end).kind === TurnEndResultKind.Suspended
        ? DROP(state)
        : to(IDLE_STATE, answerPrompt(state.promptRequestId, { kind: TurnEndResultKind.Stop, stopReason: AcpStopReason.Cancelled }));
    case SessionEventKind.StdinClosed:
      // CancelTurn was already issued (or goes out never: there is no turn id to cancel)
      return to(CLOSED);
    default:
      return assertNever(event);
  }
}

/** What the client may do now, derived from the state (no second copy of the lifecycle). */
export function availableActions(state: SessionState): { readonly prompt: boolean; readonly cancel: boolean; readonly answerPermission: boolean } {
  return {
    prompt: state.phase === AcpAgentPhase.Idle,
    cancel: state.phase === AcpAgentPhase.Prompting || state.phase === AcpAgentPhase.WaitingPermission,
    answerPermission: state.phase === AcpAgentPhase.WaitingPermission,
  };
}
