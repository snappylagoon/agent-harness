import type { MethodResult } from "@agent-harness/client-sdk";

import { AiTurnOutcome } from "../../../../packages/agent/src/records/Outcome";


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
  Unknown: "unknown",
} as const;
export type TurnStage = (typeof TurnStage)[keyof typeof TurnStage];

export type StageBadge = { readonly label: string; readonly variant: "default" | "secondary" | "destructive" | "outline" };

export type StageRow = {
  readonly terminal: boolean;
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

export const ENGINE_OUTCOME: Readonly<Record<AiTurnOutcome, TurnStage>> = {
  [AiTurnOutcome.Completed]: TurnStage.FinalAnswer,
  [AiTurnOutcome.Exhausted]: TurnStage.Exhausted,
  [AiTurnOutcome.Failed]: TurnStage.Failed,
  [AiTurnOutcome.Canceled]: TurnStage.Canceled,
  [AiTurnOutcome.Suspended]: TurnStage.AwaitingInput,
};

export const stageOf = (wire: string | null): TurnStage => {
  if (wire === null) return TurnStage.Unknown;
  if (Object.hasOwn(WIRE_STAGE, wire)) return WIRE_STAGE[wire as WireState];
  return Object.hasOwn(ENGINE_OUTCOME, wire) ? ENGINE_OUTCOME[wire as AiTurnOutcome] : TurnStage.Unknown;
};

export const rowOf = (stage: TurnStage): StageRow => ROWS[stage];

export const isTerminal = (stage: TurnStage): boolean => ROWS[stage].terminal;
export const isRetryable = (stage: TurnStage): boolean => ROWS[stage].retryable;
export const badgeOf = (stage: TurnStage): StageBadge => ROWS[stage].badge;

export const isLive = (stage: TurnStage, ended = false): boolean => !ended && !ROWS[stage].terminal;
