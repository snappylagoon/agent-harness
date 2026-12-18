import type { MethodResult } from "@agent-harness/client-sdk";

import { AiTurnOutcome } from "../../../../packages/agent/src/records/Outcome";

// The turn state as the app knows it: ONE enum, ONE table. Terminal, retryable, live and the badge are columns of the same row, so a
// state cannot be terminal in one place and unknown in another. The wire list is the protocol's `TURN_STATES`; `WIRE_STAGE` is typed
// by it, so a state the protocol adds fails to compile here (and `tests/app/TurnStage.test.ts` compares the two lists at run time).

type WireState = MethodResult<"sessions.transcript">["items"][number]["turn"]["state"];

export const TurnStage = {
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
  /** A state a newer engine sends and this app does not know: shown, never terminal, never retryable. */
  Unknown: "unknown",
} as const;
export type TurnStage = (typeof TurnStage)[keyof typeof TurnStage];

export type StageBadge = { readonly label: string; readonly variant: "default" | "secondary" | "destructive" | "outline" };

export type StageRow = {
  /** Nothing more will happen. */
  readonly terminal: boolean;
  /** The same message may be sent again. */
  readonly retryable: boolean;
  readonly badge: StageBadge;
};

const row = (terminal: boolean, retryable: boolean, label: string, variant: StageBadge["variant"]): StageRow => ({ terminal, retryable, badge: { label, variant } });

const ROWS: Readonly<Record<TurnStage, StageRow>> = {
  [TurnStage.Pending]: row(false, false, "queued", "outline"),
  [TurnStage.Running]: row(false, false, "working", "secondary"),
  [TurnStage.AwaitingApproval]: row(false, false, "waiting for your approval", "outline"),
  [TurnStage.AwaitingInput]: row(false, false, "waiting for your answer", "outline"),
  [TurnStage.AwaitingTool]: row(false, false, "waiting for a tool", "outline"),
  [TurnStage.FinalAnswer]: row(true, false, "answered", "default"),
  [TurnStage.Exhausted]: row(true, true, "stopped: out of budget", "destructive"),
  [TurnStage.Failed]: row(true, true, "failed", "destructive"),
  [TurnStage.Canceled]: row(true, true, "canceled", "outline"),
  [TurnStage.TimedOut]: row(true, true, "timed out", "destructive"),
  [TurnStage.Unknown]: row(false, false, "unknown state", "outline"),
};

/** The wire value of each protocol turn state, as a stage: typed by the protocol, so a new state is a compile error. */
const WIRE_STAGE: Readonly<Record<WireState, TurnStage>> = {
  pending: TurnStage.Pending,
  running: TurnStage.Running,
  awaiting_approval: TurnStage.AwaitingApproval,
  awaiting_input: TurnStage.AwaitingInput,
  awaiting_tool: TurnStage.AwaitingTool,
  final_answer: TurnStage.FinalAnswer,
  exhausted: TurnStage.Exhausted,
  failed: TurnStage.Failed,
  canceled: TurnStage.Canceled,
  timed_out: TurnStage.TimedOut,
};

/** The engine's end words (`turn.ended` carries an `AiTurnOutcome`, not a turn state) as a stage: typed by the engine, so a new outcome is a compile error. */
export const ENGINE_OUTCOME: Readonly<Record<AiTurnOutcome, TurnStage>> = {
  [AiTurnOutcome.Completed]: TurnStage.FinalAnswer,
  [AiTurnOutcome.Exhausted]: TurnStage.Exhausted,
  [AiTurnOutcome.Failed]: TurnStage.Failed,
  [AiTurnOutcome.Canceled]: TurnStage.Canceled,
  [AiTurnOutcome.Suspended]: TurnStage.AwaitingInput,
};

/** A wire turn state or an engine end word (or none) as a stage; only a truly new word is `Unknown`. */
export const stageOf = (wire: string | null): TurnStage => {
  if (wire === null) return TurnStage.Unknown;
  if (Object.hasOwn(WIRE_STAGE, wire)) return WIRE_STAGE[wire as WireState];
  return Object.hasOwn(ENGINE_OUTCOME, wire) ? ENGINE_OUTCOME[wire as AiTurnOutcome] : TurnStage.Unknown;
};

export const rowOf = (stage: TurnStage): StageRow => ROWS[stage];

export const isTerminal = (stage: TurnStage): boolean => ROWS[stage].terminal;
export const isRetryable = (stage: TurnStage): boolean => ROWS[stage].retryable;
export const badgeOf = (stage: TurnStage): StageBadge => ROWS[stage].badge;

/** A turn is live while nothing ended it: one rule for the stored view and the live feed (`ended` is the feed's own end mark). */
export const isLive = (stage: TurnStage, ended = false): boolean => !ended && !ROWS[stage].terminal;
