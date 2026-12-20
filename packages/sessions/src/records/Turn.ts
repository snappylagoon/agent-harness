import { assertNever } from "@agent-harness/core";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { newId } from "@agent-harness/core/Ids";
import type { Init } from "./Init";
import { DEFAULT_TENANT } from "./Session";

/**
 * A turn, how it stands, what it cost, and the journal's marker that an event of it was applied.
 *
 * A turn is written once at `running` and closed once from the run's return value; its messages are only ever appended.
 */

/** `AiTurnOutcome` plus what a turn is before it ends: running, or waiting on something outside. */
export const SessionTurnState = {
  /** Started and not yet executed: it holds its place, and guards the session, until a worker claims it. */
  Pending: "pending",
  Running: "running",
  /** Running, and holding a tool call for a person's answer (not suspended). */
  AwaitingApproval: "awaiting_approval",
  /** Suspended on a question or an approval. */
  AwaitingInput: "awaiting_input",
  /** Suspended on a parked call. */
  AwaitingTool: "awaiting_tool",
  /** `AiTurnOutcome.Completed`. */
  FinalAnswer: "final_answer",
  Exhausted: "exhausted",
  Failed: "failed",
  Canceled: "canceled",
  /** The wall-clock allowance ran out (`AiTurnOutcome.Exhausted` by seconds). */
  TimedOut: "timed_out",
} as const;
export type SessionTurnState = (typeof SessionTurnState)[keyof typeof SessionTurnState];

const OF_OUTCOME: Readonly<Record<AiTurnOutcome, SessionTurnState>> = {
  [AiTurnOutcome.Completed]: SessionTurnState.FinalAnswer,
  [AiTurnOutcome.Exhausted]: SessionTurnState.Exhausted,
  [AiTurnOutcome.Failed]: SessionTurnState.Failed,
  [AiTurnOutcome.Canceled]: SessionTurnState.Canceled,
  // A turn that waits for a person: it has not ended.
  [AiTurnOutcome.Suspended]: SessionTurnState.AwaitingInput,
};

/** The state a run's return value writes; the only place the two vocabularies meet. */
export function sessionTurnStateOf(outcome: AiTurnOutcome): SessionTurnState {
  return OF_OUTCOME[outcome];
}

/**
 * What a state is, for every question the code asks of it ("has it ended", "does a process hold it", "does it wait"). One
 * `Record` over `SessionTurnState`: a state added to the enum does not compile until it is classified here, and every set below
 * is read off this table, so no list is written twice.
 */
export const TurnStateClass = {
  /** Queued: holds its place, and guards the session, until a worker claims it. */
  Queued: "queued",
  /** A process runs it. */
  Running: "running",
  /** A process runs it and holds a tool call for a person's answer. */
  Approval: "approval",
  /** Suspended: no process holds it; something outside resolves it. */
  Suspended: "suspended",
  /** Over: nothing more happens to it. */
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

/** Every state, in the enum's order. */
export const SESSION_TURN_STATES: readonly SessionTurnState[] = Object.values(SessionTurnState);

/** The class of `state`: total, so a state nobody classified is a compile error, never a silent default. */
export function sessionTurnStateClass(state: SessionTurnState): TurnStateClass {
  return CLASS_OF[state];
}

function statesOf(...classes: readonly TurnStateClass[]): readonly SessionTurnState[] {
  return SESSION_TURN_STATES.filter((state) => classes.includes(CLASS_OF[state]));
}

/** Over: `final_answer`, `exhausted`, `failed`, `canceled`, `timed_out`. */
export const TERMINAL_TURN_STATES = statesOf(TurnStateClass.Ended);

/** Not over: `pending`, `running`, `awaiting_approval`, `awaiting_input`, `awaiting_tool` (at most one per session). */
export const OPEN_TURN_STATES = statesOf(TurnStateClass.Queued, TurnStateClass.Running, TurnStateClass.Approval, TurnStateClass.Suspended);

/** A process holds the turn and beats: `running`, and `awaiting_approval` (it holds a call for a person). The sweeper looks here. */
export const HELD_TURN_STATES = statesOf(TurnStateClass.Running, TurnStateClass.Approval);

/** No process holds the turn; a resolve, a cancel or an expiry moves it: `awaiting_input`, `awaiting_tool`. */
export const SUSPENDED_TURN_STATES = statesOf(TurnStateClass.Suspended);

/** The turn waits on something outside (a person's answer, a parked call): the "waiting" report lists these three. */
export const WAITING_TURN_STATES = statesOf(TurnStateClass.Approval, TurnStateClass.Suspended);

/** A cancel can be asked for: a process holds it, or it is suspended (a `pending` turn is cancelled outright, not marked). */
export const CANCELLABLE_TURN_STATES = statesOf(TurnStateClass.Running, TurnStateClass.Approval, TurnStateClass.Suspended);

/** Why each state is in the sets above: the decision, written once. */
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

/** The turn has ended: nothing more happens to it. */
export function sessionTurnStateTerminal(state: SessionTurnState): boolean {
  return CLASS_OF[state] === TurnStateClass.Ended;
}

/** A process holds the turn: it runs, or it holds a call for a person (`awaiting_approval`), its worker beating. */
export function sessionTurnStateHeld(state: SessionTurnState): boolean {
  return HELD_TURN_STATES.includes(state);
}

/**
 * The turn is taken up again after it waited: what it waited on (`suspension`) is still stored, as it is from the suspension until the
 * resumed run ends (`pending` after a resolve, or `running` again). A fresh turn has none. The one place that reads the marker.
 */
export function sessionTurnResuming(turn: Pick<SessionTurn, "suspension">): boolean {
  return Object.keys(turn.suspension).length > 0;
}

/** The turn is suspended (`awaiting_input`, `awaiting_tool`): a resolve or a cancel moves it. */
export function sessionTurnStateSuspended(state: SessionTurnState): boolean {
  return CLASS_OF[state] === TurnStateClass.Suspended;
}

/** The turn waits on something outside: a person's answer or a parked call. */
export function sessionTurnStateWaiting(state: SessionTurnState): boolean {
  return WAITING_TURN_STATES.includes(state);
}

export type SessionTurn = {
  sessionId: string;
  /** The timeline it was generated on. */
  originTimelineId: string;
  /** parent.depth + 1 */
  depth: number;
  id: string;
  parentTurnId: string | null;
  /** Set when a fork copied it. */
  originTurnId: string | null;
  /** A continuation's origin: the turn this one continues, started by the delivery of one of its jobs. */
  continuesTurnId: string | null;
  /** What started the turn when it was not a person's message (`TurnTrigger`, from `request.metadata.trigger`); null for a person's. */
  trigger: string | null;
  /** The job whose result started the turn (`request.metadata.job_id`); with several results batched into it, the first job's. */
  jobId: string | null;
  /** The client's revision of the agent the turn ran: opaque, never parsed here. */
  agentRevision: string | null;
  /** The session's, kept here so a client's `externalRef` is unique within it. */
  tenant: string;
  /** The client's correlation id (its job, its record): unique per tenant. */
  externalRef: string | null;
  /** api, or pod:<image> */
  executedIn: string;
  state: SessionTurnState;
  /** The suspension's node name; null unless awaiting. */
  resumeState: string | null;
  suspendedAt: Date | null;
  /** What it waits on (`AiSuspension`), while awaiting; kept until the resumed run ends. */
  suspension: Record<string, unknown>;
  /** What arrived for it (`AiResolution`s), from `resolve` until the run that takes them up ends. */
  resolutions: unknown[];
  /** The first deadline of what it waits on: when a sweeper looks at it again. */
  deadlineAt: Date | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Every model call, routing included. */
  stepsCount: number;
  toolCallsCount: number;
  /** Compute only. */
  durationMs: number;
  /** Suspended, across resumes. */
  waitedMs: number;
  /** A decimal string: the sum of its messages' (`records/Usage`); null while any is unpriced. */
  costUsd: string | null;
  /** Its messages with no price: why `costUsd` is null. */
  unpricedMessages: number;
  startedAt: Date | null;
  endedAt: Date | null;
  /** The newest sign of life: a committed event, or the runner's heartbeat. */
  lastEventAt: Date | null;
  /** What the turn was asked (`TurnRequest`): another process executes it. */
  request: Record<string, unknown>;
  /** A cancel was asked for: the turn's own process stops it at its next check. */
  cancelRequestedAt: Date | null;
  cancelReason: string | null;
  /** Who is executing it: a worker name; set when a turn leaves `pending`. */
  claimedBy: string | null;
  /**
   * The runtime session its loop runs in, when the runtime has one: a worker taking the turn over reconnects to it, or
   * stops it before going on from the turn's last checkpoint.
   */
  runtimeSessionId: string | null;
  /** What the caller said about the request; the loop got it too. */
  metadata: Record<string, string>;
  /**
   * Why a turn that did not complete did not, labelled (`agent/records/Cause`): set by every terminal write of a turn
   * that did not reach `final_answer`, the detail bounded and screened as it is written.
   */
  causeCategory: string | null;
  causeCode: string | null;
  causeMessage: string | null;
  /** The facts that explain it, with its `source` and `retryable`. */
  causeDetail: Record<string, unknown> | null;
  /** The cause's code and message again, for the readers that do not read the cause yet: dual-written, then retired. */
  errorCode: string | null;
  errorMessage: string | null;
  /**
   * What the turn ran with, written when it was executed: the model, the harness, and a snapshot (the session graph,
   * the settings in force, the definition) so it can be explained after any of it is edited.
   */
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

/** A cancel was asked for and the turn has not yet ended: what a run calls `cancelling`. */
export function sessionTurnCancelling(turn: SessionTurn): boolean {
  return turn.cancelRequestedAt !== null && !sessionTurnStateTerminal(turn.state);
}

/** One span of a turn's JSONL trace. Zero or many per turn: a resume opens a new span. */
export type SessionTurnTrace = {
  sessionId: string;
  turnId: string;
  /** The JSONL object key. */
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

/**
 * The journal's idempotency marker: a commit event applied is `(turnId, seq)`, once.
 *
 * Written in the same transaction as the rows the event produced, so a redelivered event hits the key and is a no-op,
 * and a gap in `seq` is detectable.
 */
export type SessionAppliedEvent = {
  turnId: string;
  seq: number;
  kind: string;
  appliedAt: Date | null;
};

/**
 * What can happen to a turn, as one table (`turnStep`). A state is never assigned by hand: a service names the event, the
 * repository writes the move as one conditional `UPDATE ... WHERE state IN (turnSources(event))`, and a writer that lost the
 * race is told so (`false`), never overwritten.
 */
export const TurnEventKind = {
  /** `pending` to `running`: a worker takes the turn. */
  Claim: "claim",
  /** `running` to `awaiting_approval`: a call is held for a person. */
  HoldApproval: "hold_approval",
  /** `awaiting_approval` to `running`: no call is held. */
  ReleaseApproval: "release_approval",
  /** A held turn suspends (`to`: `awaiting_input` or `awaiting_tool`). */
  Suspend: "suspend",
  /** `awaiting_input` or `awaiting_tool` to `pending`: what arrived is handed to it. */
  Resolve: "resolve",
  /** A held turn ends (`to`: a terminal state). */
  End: "end",
  /** `pending` to `canceled`, before any process held it. */
  CancelPending: "cancel_pending",
  /** A suspended turn is canceled. */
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

/** Where `event` takes a turn that is in `state`; null when the rule refuses it (the turn is not where the event needs it). */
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

/** The states `event` can start from: read off `turnStep`, so the `WHERE` of the update and the rule cannot drift. */
export function turnSources(event: TurnEvent): readonly SessionTurnState[] {
  return SESSION_TURN_STATES.filter((state) => turnStep(state, event) !== null);
}

/** The state `event` leaves a turn in (the same for every source), or null when no state can take it. */
export function turnTarget(event: TurnEvent): SessionTurnState | null {
  const [source] = turnSources(event);
  return source === undefined ? null : turnStep(source, event);
}
