/**
 * The life of one app-server turn: one pure reducer over a discriminated union.
 *
 * | State \ event        | spawned | thread_started | turn_started | approval_requested | approval_answered | interrupt_requested | turn_completed (this turn) | turn_failed | process_exited |
 * |----------------------|---------|----------------|--------------|--------------------|-------------------|---------------------|----------------------------|-------------|----------------|
 * | idle                 | initializing | .         | .            | .                  | .                 | .                   | .                          | .           | closed         |
 * | initializing         | .       | thread_ready   | .            | .                  | .                 | .                   | .                          | failed      | failed         |
 * | thread_ready         | .       | .              | turn_running | .                  | .                 | .                   | .                          | failed      | failed         |
 * | turn_running         | .       | .              | . (stale id) | awaiting_approval  | .                 | interrupting        | completed / failed         | failed      | failed         |
 * | awaiting_approval    | .       | .              | .            | + id               | - id (none left: turn_running) | interrupting | completed / failed       | failed      | failed         |
 * | interrupting         | .       | .              | .            | .                  | .                 | .                   | completed                  | failed      | closed         |
 * | completed            | .       | .              | .            | .                  | .                 | .                   | .                          | .           | closed         |
 * | failed               | .       | .              | .            | .                  | .                 | .                   | .                          | .           | .              |
 * | closed               | .       | .              | .            | .                  | .                 | .                   | .                          | .           | .              |
 *
 * `.` is no change. `delta`, `item_started`, `item_completed`, `usage_updated` and `initialized` never change the state:
 * they are facts the reader reports. A `turn_completed` for another turn id is stale and ignored.
 */

import { CodexTurnStatus } from "./Protocol";

export const CodexPhase = {
  Idle: "idle",
  Initializing: "initializing",
  ThreadReady: "thread_ready",
  TurnRunning: "turn_running",
  AwaitingApproval: "awaiting_approval",
  Interrupting: "interrupting",
  Completed: "completed",
  Failed: "failed",
  Closed: "closed",
} as const;
export type CodexPhase = (typeof CodexPhase)[keyof typeof CodexPhase];

export type CodexTurnState =
  | { readonly phase: typeof CodexPhase.Idle }
  | { readonly phase: typeof CodexPhase.Initializing }
  | { readonly phase: typeof CodexPhase.ThreadReady; readonly threadId: string }
  | { readonly phase: typeof CodexPhase.TurnRunning; readonly threadId: string; readonly turnId: string }
  | {
      readonly phase: typeof CodexPhase.AwaitingApproval;
      readonly threadId: string;
      readonly turnId: string;
      readonly requestIds: readonly string[];
    }
  | { readonly phase: typeof CodexPhase.Interrupting; readonly threadId: string; readonly turnId: string }
  | { readonly phase: typeof CodexPhase.Completed; readonly threadId: string; readonly turnId: string }
  | { readonly phase: typeof CodexPhase.Failed; readonly reason: string }
  | { readonly phase: typeof CodexPhase.Closed };

export const CodexEventKind = {
  Spawned: "spawned",
  Initialized: "initialized",
  ThreadStarted: "thread_started",
  TurnStarted: "turn_started",
  Delta: "delta",
  ItemStarted: "item_started",
  ItemCompleted: "item_completed",
  ApprovalRequested: "approval_requested",
  ApprovalAnswered: "approval_answered",
  UsageUpdated: "usage_updated",
  TurnCompleted: "turn_completed",
  TurnFailed: "turn_failed",
  InterruptRequested: "interrupt_requested",
  ProcessExited: "process_exited",
} as const;

export type CodexTurnEvent =
  | { readonly kind: typeof CodexEventKind.Spawned }
  | { readonly kind: typeof CodexEventKind.Initialized }
  | { readonly kind: typeof CodexEventKind.ThreadStarted; readonly threadId: string }
  | { readonly kind: typeof CodexEventKind.TurnStarted; readonly turnId: string }
  | { readonly kind: typeof CodexEventKind.Delta }
  | { readonly kind: typeof CodexEventKind.ItemStarted }
  | { readonly kind: typeof CodexEventKind.ItemCompleted }
  | { readonly kind: typeof CodexEventKind.ApprovalRequested; readonly requestId: string }
  | { readonly kind: typeof CodexEventKind.ApprovalAnswered; readonly requestId: string }
  | { readonly kind: typeof CodexEventKind.UsageUpdated }
  | { readonly kind: typeof CodexEventKind.TurnCompleted; readonly turnId: string; readonly status: CodexTurnStatus }
  | { readonly kind: typeof CodexEventKind.TurnFailed; readonly message: string }
  | { readonly kind: typeof CodexEventKind.InterruptRequested }
  | { readonly kind: typeof CodexEventKind.ProcessExited; readonly code: number | null };

export const IDLE: CodexTurnState = { phase: CodexPhase.Idle };

/** The turn is on the server and can be interrupted. */
export function isInFlight(state: CodexTurnState): state is Extract<CodexTurnState, { phase: "turn_running" | "awaiting_approval" }> {
  return state.phase === CodexPhase.TurnRunning || state.phase === CodexPhase.AwaitingApproval;
}

/** No event moves the turn any more (a process exit may still close it). */
export function isSettled(state: CodexTurnState): boolean {
  return state.phase === CodexPhase.Completed || state.phase === CodexPhase.Failed || state.phase === CodexPhase.Closed;
}

function exited(code: number | null): CodexTurnState {
  return { phase: CodexPhase.Failed, reason: `the process exited${code === null ? "" : ` (code ${code})`} mid-turn` };
}

export function reduceTurn(state: CodexTurnState, event: CodexTurnEvent): CodexTurnState {
  switch (state.phase) {
    case CodexPhase.Idle:
      if (event.kind === CodexEventKind.Spawned) return { phase: CodexPhase.Initializing };
      if (event.kind === CodexEventKind.ProcessExited) return { phase: CodexPhase.Closed };
      return state;
    case CodexPhase.Initializing:
      if (event.kind === CodexEventKind.ThreadStarted) return { phase: CodexPhase.ThreadReady, threadId: event.threadId };
      if (event.kind === CodexEventKind.TurnFailed) return { phase: CodexPhase.Failed, reason: event.message };
      if (event.kind === CodexEventKind.ProcessExited) return exited(event.code);
      return state;
    case CodexPhase.ThreadReady:
      if (event.kind === CodexEventKind.TurnStarted) {
        return { phase: CodexPhase.TurnRunning, threadId: state.threadId, turnId: event.turnId };
      }
      if (event.kind === CodexEventKind.TurnFailed) return { phase: CodexPhase.Failed, reason: event.message };
      if (event.kind === CodexEventKind.ProcessExited) return exited(event.code);
      return state;
    case CodexPhase.TurnRunning:
      return running(state, event);
    case CodexPhase.AwaitingApproval:
      return awaiting(state, event);
    case CodexPhase.Interrupting:
      if (event.kind === CodexEventKind.TurnCompleted && event.turnId === state.turnId) {
        return { phase: CodexPhase.Completed, threadId: state.threadId, turnId: state.turnId };
      }
      if (event.kind === CodexEventKind.TurnFailed) return { phase: CodexPhase.Failed, reason: event.message };
      if (event.kind === CodexEventKind.ProcessExited) return { phase: CodexPhase.Closed };
      return state;
    case CodexPhase.Completed:
      return event.kind === CodexEventKind.ProcessExited ? { phase: CodexPhase.Closed } : state;
    case CodexPhase.Failed:
    case CodexPhase.Closed:
      return state;
  }
}

type Running = Extract<CodexTurnState, { phase: "turn_running" }>;
type Awaiting = Extract<CodexTurnState, { phase: "awaiting_approval" }>;

/** What ends a turn that is on the server, for both of its phases. */
function ending(state: Running | Awaiting, event: CodexTurnEvent): CodexTurnState | null {
  switch (event.kind) {
    case CodexEventKind.TurnCompleted:
      if (event.turnId !== state.turnId) return state; // stale: another turn's end
      if (event.status === CodexTurnStatus.Failed) return { phase: CodexPhase.Failed, reason: "the turn failed" };
      return { phase: CodexPhase.Completed, threadId: state.threadId, turnId: state.turnId };
    case CodexEventKind.TurnFailed:
      return { phase: CodexPhase.Failed, reason: event.message };
    case CodexEventKind.ProcessExited:
      return exited(event.code);
    case CodexEventKind.InterruptRequested:
      return { phase: CodexPhase.Interrupting, threadId: state.threadId, turnId: state.turnId };
    default:
      return null;
  }
}

function running(state: Running, event: CodexTurnEvent): CodexTurnState {
  const ended = ending(state, event);
  if (ended !== null) return ended;
  if (event.kind === CodexEventKind.ApprovalRequested) {
    return { phase: CodexPhase.AwaitingApproval, threadId: state.threadId, turnId: state.turnId, requestIds: [event.requestId] };
  }
  return state;
}

function awaiting(state: Awaiting, event: CodexTurnEvent): CodexTurnState {
  const ended = ending(state, event);
  if (ended !== null) return ended;
  if (event.kind === CodexEventKind.ApprovalRequested) {
    return { ...state, requestIds: [...state.requestIds, event.requestId] };
  }
  if (event.kind === CodexEventKind.ApprovalAnswered) {
    const left = state.requestIds.filter((id) => id !== event.requestId);
    if (left.length === state.requestIds.length) return state; // an answer to nothing we asked: stale
    return left.length === 0
      ? { phase: CodexPhase.TurnRunning, threadId: state.threadId, turnId: state.turnId }
      : { ...state, requestIds: left };
  }
  return state;
}
