import { assertNever } from "@agent-harness/protocol/Never";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { newId } from "@agent-harness/core/Ids";
import type { Init } from "./Init";
import { DEFAULT_TENANT } from "./Session";


export const SessionTurnState = {
  Pending: "pending",
  Running: "running",
  AwaitingApproval: "awaiting_approval",
  AwaitingInput: "awaiting_input",
  AwaitingTool: "awaiting_tool",
  FinalAnswer: "final_answer",
  Exhausted: "exhausted",
  Failed: "failed",
  Canceled: "canceled",
  TimedOut: "timed_out",
} as const;
export type SessionTurnState = (typeof SessionTurnState)[keyof typeof SessionTurnState];

const OF_OUTCOME: Readonly<Record<AiTurnOutcome, SessionTurnState>> = {
  [AiTurnOutcome.Completed]: SessionTurnState.FinalAnswer,
  [AiTurnOutcome.Exhausted]: SessionTurnState.Exhausted,
  [AiTurnOutcome.Failed]: SessionTurnState.Failed,
  [AiTurnOutcome.Canceled]: SessionTurnState.Canceled,
  [AiTurnOutcome.Suspended]: SessionTurnState.AwaitingInput,
};

export function sessionTurnStateOf(outcome: AiTurnOutcome): SessionTurnState {
  return OF_OUTCOME[outcome];
}

export const TurnStateClass = {
  Queued: "queued",
  Running: "running",
  Approval: "approval",
  Suspended: "suspended",
  Ended: "ended",
} as const;
export type TurnStateClass = (typeof TurnStateClass)[keyof typeof TurnStateClass];

const CLASS_OF: Readonly<Record<SessionTurnState, TurnStateClass>> = {
  [SessionTurnState.Pending]: TurnStateClass.Queued,
  [SessionTurnState.Running]: TurnStateClass.Running,
  [SessionTurnState.AwaitingApproval]: TurnStateClass.Approval,
  [SessionTurnState.AwaitingInput]: TurnStateClass.Suspended,
  [SessionTurnState.AwaitingTool]: TurnStateClass.Suspended,
  [SessionTurnState.FinalAnswer]: TurnStateClass.Ended,
  [SessionTurnState.Exhausted]: TurnStateClass.Ended,
  [SessionTurnState.Failed]: TurnStateClass.Ended,
  [SessionTurnState.Canceled]: TurnStateClass.Ended,
  [SessionTurnState.TimedOut]: TurnStateClass.Ended,
};

/** The metadata key of a delegate launch turn: the launcher (the sub-agent runner) runs that turn itself, so no worker loop claims it. */
export const ASSIGNED_BY_CALL = "assigned_by_call";
/** Legacy persisted key, retained for replay and old worker loops. */
export const DELEGATED_BY_CALL = "delegated_by_call";

export function assignmentCallOf(metadata: Readonly<Record<string, string>>): string | undefined {
  return metadata[ASSIGNED_BY_CALL] ?? metadata[DELEGATED_BY_CALL];
}

export function subagentNameOf(metadata: Readonly<Record<string, string>>): string | undefined {
  return metadata["subagent"] ?? metadata["delegate"];
}

export const SESSION_TURN_STATES: readonly SessionTurnState[] = Object.values(SessionTurnState);

export function sessionTurnStateClass(state: SessionTurnState): TurnStateClass {
  return CLASS_OF[state];
}

function statesOf(...classes: readonly TurnStateClass[]): readonly SessionTurnState[] {
  return SESSION_TURN_STATES.filter((state) => classes.includes(CLASS_OF[state]));
}

export const TERMINAL_TURN_STATES = statesOf(TurnStateClass.Ended);

export const OPEN_TURN_STATES = statesOf(TurnStateClass.Queued, TurnStateClass.Running, TurnStateClass.Approval, TurnStateClass.Suspended);

export const HELD_TURN_STATES = statesOf(TurnStateClass.Running, TurnStateClass.Approval);

export const SUSPENDED_TURN_STATES = statesOf(TurnStateClass.Suspended);

/** The open states in which a turn goes on without a person. */
export const WORKING_TURN_STATES: readonly SessionTurnState[] = [SessionTurnState.Pending, SessionTurnState.Running, SessionTurnState.AwaitingTool];

export const WAITING_TURN_STATES = statesOf(TurnStateClass.Approval, TurnStateClass.Suspended);

export const CANCELLABLE_TURN_STATES = statesOf(TurnStateClass.Running, TurnStateClass.Approval, TurnStateClass.Suspended);

export const TURN_STATE_WHY: Readonly<Record<SessionTurnState, string>> = {
  [SessionTurnState.Pending]: "open, not held: it waits for a worker to claim it; cancelled outright, never marked",
  [SessionTurnState.Running]: "open, held, cancellable: a process runs it",
  [SessionTurnState.AwaitingApproval]: "open, held, cancellable, waiting: a process runs it and a person must answer a held call",
  [SessionTurnState.AwaitingInput]: "open, suspended, cancellable, waiting: a person's answer resumes it",
  [SessionTurnState.AwaitingTool]: "open, suspended, cancellable, waiting: a parked call's result resumes it",
  [SessionTurnState.FinalAnswer]: "ended",
  [SessionTurnState.Exhausted]: "ended",
  [SessionTurnState.Failed]: "ended",
  [SessionTurnState.Canceled]: "ended",
  [SessionTurnState.TimedOut]: "ended",
};

export function sessionTurnStateTerminal(state: SessionTurnState): boolean {
  return CLASS_OF[state] === TurnStateClass.Ended;
}

export function sessionTurnStateHeld(state: SessionTurnState): boolean {
  return HELD_TURN_STATES.includes(state);
}

export function sessionTurnResuming(turn: Pick<SessionTurn, "suspension">): boolean {
  return Object.keys(turn.suspension).length > 0;
}

export function sessionTurnStateSuspended(state: SessionTurnState): boolean {
  return CLASS_OF[state] === TurnStateClass.Suspended;
}

export function sessionTurnStateWaiting(state: SessionTurnState): boolean {
  return WAITING_TURN_STATES.includes(state);
}

export type SessionTurn = {
  sessionId: string;
  originTimelineId: string;
  depth: number;
  id: string;
  parentTurnId: string | null;
  originTurnId: string | null;
  continuesTurnId: string | null;
  trigger: string | null;
  jobId: string | null;
  agentRevision: string | null;
  tenant: string;
  externalRef: string | null;
  executedIn: string;
  state: SessionTurnState;
  resumeState: string | null;
  suspendedAt: Date | null;
  suspension: Record<string, unknown>;
  resolutions: unknown[];
  deadlineAt: Date | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  stepsCount: number;
  toolCallsCount: number;
  durationMs: number;
  waitedMs: number;
  costUsd: string | null;
  unpricedMessages: number;
  startedAt: Date | null;
  endedAt: Date | null;
  lastEventAt: Date | null;
  /** The highest journal event seq applied for this turn; the journal ignores a seq at or below it. */
  lastAppliedSeq: number;
  request: Record<string, unknown>;
  cancelRequestedAt: Date | null;
  cancelReason: string | null;
  claimedBy: string | null;
  runtimeSessionId: string | null;
  metadata: Record<string, string>;
  causeCategory: string | null;
  causeCode: string | null;
  causeMessage: string | null;
  causeDetail: Record<string, unknown> | null;
  errorCode: string | null;
  errorMessage: string | null;
  model: string | null;
  harness: string | null;
  snapshot: Record<string, unknown>;
};

export function newSessionTurn(init: Init<SessionTurn, "sessionId" | "originTimelineId" | "depth">): SessionTurn {
  return {
    id: newId(),
    parentTurnId: null,
    originTurnId: null,
    continuesTurnId: null,
    trigger: null,
    jobId: null,
    agentRevision: null,
    tenant: DEFAULT_TENANT,
    externalRef: null,
    executedIn: "api",
    state: SessionTurnState.Running,
    resumeState: null,
    suspendedAt: null,
    suspension: {},
    resolutions: [],
    deadlineAt: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    stepsCount: 0,
    toolCallsCount: 0,
    durationMs: 0,
    waitedMs: 0,
    costUsd: null,
    unpricedMessages: 0,
    startedAt: null,
    endedAt: null,
    lastEventAt: null,
    lastAppliedSeq: 0,
    request: {},
    cancelRequestedAt: null,
    cancelReason: null,
    claimedBy: null,
    runtimeSessionId: null,
    metadata: {},
    causeCategory: null,
    causeCode: null,
    causeMessage: null,
    causeDetail: null,
    errorCode: null,
    errorMessage: null,
    model: null,
    harness: null,
    snapshot: {},
    ...init,
  };
}

export function sessionTurnCancelling(turn: SessionTurn): boolean {
  return turn.cancelRequestedAt !== null && !sessionTurnStateTerminal(turn.state);
}

export type SessionTurnTrace = {
  sessionId: string;
  turnId: string;
  blobRef: string;
  id: string;
  attempt: number;
  format: string;
  eventCount: number;
  sizeBytes: number;
  startedAt: Date | null;
  endedAt: Date | null;
};

export function newSessionTurnTrace(init: Init<SessionTurnTrace, "sessionId" | "turnId" | "blobRef">): SessionTurnTrace {
  return {
    id: newId(),
    attempt: 1,
    format: "jsonl",
    eventCount: 0,
    sizeBytes: 0,
    startedAt: null,
    endedAt: null,
    ...init,
  };
}

export const TurnEventKind = {
  Claim: "claim",
  HoldApproval: "hold_approval",
  ReleaseApproval: "release_approval",
  Suspend: "suspend",
  Resolve: "resolve",
  End: "end",
  CancelPending: "cancel_pending",
  CancelWaiting: "cancel_waiting",
} as const;
export type TurnEventKind = (typeof TurnEventKind)[keyof typeof TurnEventKind];

export type TurnEvent =
  | { readonly kind: typeof TurnEventKind.Claim }
  | { readonly kind: typeof TurnEventKind.HoldApproval; readonly askAnnouncedSeparately?: boolean }
  | { readonly kind: typeof TurnEventKind.ReleaseApproval }
  | { readonly kind: typeof TurnEventKind.Suspend; readonly to: SessionTurnState }
  | { readonly kind: typeof TurnEventKind.Resolve }
  | { readonly kind: typeof TurnEventKind.End; readonly to: SessionTurnState }
  | { readonly kind: typeof TurnEventKind.CancelPending }
  | { readonly kind: typeof TurnEventKind.CancelWaiting };

export function turnStep(state: SessionTurnState, event: TurnEvent): SessionTurnState | null {
  const klass = CLASS_OF[state];
  switch (event.kind) {
    case TurnEventKind.Claim:
      return klass === TurnStateClass.Queued ? SessionTurnState.Running : null;
    case TurnEventKind.HoldApproval:
      return klass === TurnStateClass.Running ? SessionTurnState.AwaitingApproval : null;
    case TurnEventKind.ReleaseApproval:
      return klass === TurnStateClass.Approval ? SessionTurnState.Running : null;
    case TurnEventKind.Suspend:
      return (klass === TurnStateClass.Running || klass === TurnStateClass.Approval) && CLASS_OF[event.to] === TurnStateClass.Suspended
        ? event.to
        : null;
    case TurnEventKind.Resolve:
      return klass === TurnStateClass.Suspended ? SessionTurnState.Pending : null;
    case TurnEventKind.End:
      return (klass === TurnStateClass.Running || klass === TurnStateClass.Approval) && CLASS_OF[event.to] === TurnStateClass.Ended
        ? event.to
        : null;
    case TurnEventKind.CancelPending:
      return klass === TurnStateClass.Queued ? SessionTurnState.Canceled : null;
    case TurnEventKind.CancelWaiting:
      return klass === TurnStateClass.Suspended ? SessionTurnState.Canceled : null;
    default:
      return assertNever(event);
  }
}

export function turnSources(event: TurnEvent): readonly SessionTurnState[] {
  return SESSION_TURN_STATES.filter((state) => turnStep(state, event) !== null);
}

export function turnTarget(event: TurnEvent): SessionTurnState | null {
  const [source] = turnSources(event);
  return source === undefined ? null : turnStep(source, event);
}
