import { type AiAgentEvent, AiAgentEventKind } from "@agent-harness/agent";

/** The journal writes buffered events in one unit. These are the limits of one batch. */
export const BATCH_FLUSH_MS = 200;
export const BATCH_MAX_EVENTS = 256;

/**
 * Event kinds that must be durable before the caller goes on: a person is asked or has answered, the turn suspends,
 * or a tool call is requested or starts running (a delegate, a second connection and a restart read the pending or running call; its side effects follow).
 * Their commit() promise resolves only after the batch that holds them is committed.
 */
const FLUSH_NOW: ReadonlySet<string> = new Set<string>([
  AiAgentEventKind.RuntimeUpdated,
  AiAgentEventKind.AskRequested,
  AiAgentEventKind.AskAnswered,
  AiAgentEventKind.AskDeclined,
  AiAgentEventKind.AskExpired,
  AiAgentEventKind.ToolApprovalRequested,
  AiAgentEventKind.ToolApprovalAccepted,
  AiAgentEventKind.ToolApprovalDenied,
  AiAgentEventKind.PermissionRequested,
  AiAgentEventKind.PermissionApproved,
  AiAgentEventKind.PermissionDenied,
  AiAgentEventKind.TurnSuspended,
  AiAgentEventKind.ToolCallsRequested,
  AiAgentEventKind.ToolStarted,
]);

export function flushesAtOnce(event: AiAgentEvent): boolean {
  return FLUSH_NOW.has(event.kind);
}

/**
 * Phases of the batch buffer.
 *
 * | phase     | event          | next phase | action                                  |
 * |-----------|----------------|------------|-----------------------------------------|
 * | idle      | enqueue        | buffering  | arm the timer (flush now when risky)    |
 * | buffering | enqueue        | buffering  | flush when risky or full                |
 * | buffering | flush          | idle       | write the batch                         |
 * | idle      | flush          | idle       | nothing                                 |
 * | any       | fail           | failed     | discard the buffer                      |
 * | failed    | enqueue, flush | failed     | throw the stored error                  |
 */
export const BatchPhase = {
  Idle: "idle",
  Buffering: "buffering",
  Failed: "failed",
} as const;
export type BatchPhase = (typeof BatchPhase)[keyof typeof BatchPhase];

export type BatchState =
  | { readonly phase: typeof BatchPhase.Idle }
  | { readonly phase: typeof BatchPhase.Buffering; readonly events: readonly AiAgentEvent[] }
  | { readonly phase: typeof BatchPhase.Failed; readonly error: unknown };

export const BatchEventKind = {
  Enqueue: "enqueue",
  Flush: "flush",
  Fail: "fail",
  Discard: "discard",
} as const;

export type BatchEvent =
  | { readonly kind: typeof BatchEventKind.Enqueue; readonly event: AiAgentEvent }
  | { readonly kind: typeof BatchEventKind.Flush }
  | { readonly kind: typeof BatchEventKind.Fail; readonly error: unknown }
  | { readonly kind: typeof BatchEventKind.Discard };

export const BatchActionKind = {
  None: "none",
  ArmTimer: "arm_timer",
  /** Write these events in one unit, in order. */
  Write: "write",
  Throw: "throw",
} as const;

export type BatchAction =
  | { readonly kind: typeof BatchActionKind.None }
  | { readonly kind: typeof BatchActionKind.ArmTimer }
  | { readonly kind: typeof BatchActionKind.Write; readonly events: readonly AiAgentEvent[] }
  | { readonly kind: typeof BatchActionKind.Throw; readonly error: unknown };

export const batchIdle: BatchState = { phase: BatchPhase.Idle };

const none: BatchAction = { kind: BatchActionKind.None };

export function batchStep(state: BatchState, input: BatchEvent, maxEvents: number = BATCH_MAX_EVENTS): { readonly state: BatchState; readonly action: BatchAction } {
  switch (input.kind) {
    case BatchEventKind.Fail:
      return { state: { phase: BatchPhase.Failed, error: input.error }, action: none };
    case BatchEventKind.Discard:
      return { state: state.phase === BatchPhase.Failed ? state : batchIdle, action: none };
    case BatchEventKind.Flush:
      switch (state.phase) {
        case BatchPhase.Failed:
          return { state, action: { kind: BatchActionKind.Throw, error: state.error } };
        case BatchPhase.Idle:
          return { state, action: none };
        case BatchPhase.Buffering:
          return { state: batchIdle, action: { kind: BatchActionKind.Write, events: state.events } };
      }
      return { state, action: none };
    case BatchEventKind.Enqueue:
      switch (state.phase) {
        case BatchPhase.Failed:
          return { state, action: { kind: BatchActionKind.Throw, error: state.error } };
        case BatchPhase.Idle:
        case BatchPhase.Buffering: {
          const events = state.phase === BatchPhase.Buffering ? [...state.events, input.event] : [input.event];
          if (flushesAtOnce(input.event) || events.length >= maxEvents) {
            return { state: batchIdle, action: { kind: BatchActionKind.Write, events } };
          }
          return { state: { phase: BatchPhase.Buffering, events }, action: state.phase === BatchPhase.Idle ? { kind: BatchActionKind.ArmTimer } : none };
        }
      }
  }
  return { state, action: none };
}
