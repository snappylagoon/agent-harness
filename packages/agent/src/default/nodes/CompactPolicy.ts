import { APPLY_CHECKPOINTS, type ApplyCheckpoints } from "@agent-harness/core";

/** A checkpoint applied by cadence must cover at least this many turns (before the kept recent turns). */
export const CADENCE_MIN_TURNS = 6;

/**
 * The bound prefix moves only in steps of this many turns, so the sent prefix stays byte-stable between steps.
 * It mirrors `WINDOW_STEP_TURNS` in `packages/sessions/src/Context.ts` (the agent package must not import sessions).
 */
export const CADENCE_STEP_TURNS = 4;

export const CHECKPOINT_DECISION = {
  Apply: "apply",
  Skip: "skip",
} as const;
export type CheckpointDecision = (typeof CHECKPOINT_DECISION)[keyof typeof CHECKPOINT_DECISION];

/**
 * The covered-turn count rounded down to a multiple of `CADENCE_STEP_TURNS`. The covered turns lie before the
 * `keepRecentTurns` boundary; with no turn kept there is no valid boundary and the count is 0.
 */
export function quantizedCoverTurns(coveredTurnCount: number, keepRecentTurns: number): number {
  if (keepRecentTurns < 1 || coveredTurnCount < 1) {
    return 0;
  }
  return Math.floor(coveredTurnCount / CADENCE_STEP_TURNS) * CADENCE_STEP_TURNS;
}

export type CheckpointPolicyInput = {
  readonly policy: ApplyCheckpoints;
  /** The size of the history now, and the threshold it is measured against (null: no threshold known, always over). */
  readonly size: number;
  readonly over: number | null;
  /** True when the turn has generated nothing yet. */
  readonly atTurnStart: boolean;
  /** How many turns the ready checkpoint covers. */
  readonly coveredTurns: number;
  readonly keepRecentTurns: number;
  /** The window itself is at risk (size above the hard limit): applies under either policy, also mid-turn. */
  readonly windowAtRisk?: boolean;
};

/** Whether a ready checkpoint is bound now. Pure: the policy, not the readiness, is decided here. */
export function shouldApplyCheckpoint(input: CheckpointPolicyInput): CheckpointDecision {
  if (input.windowAtRisk === true) {
    return CHECKPOINT_DECISION.Apply;
  }
  if (!input.atTurnStart) {
    return CHECKPOINT_DECISION.Skip;
  }
  const overThreshold = input.over === null || input.size > input.over;
  switch (input.policy) {
    case APPLY_CHECKPOINTS.OnThreshold:
      return overThreshold ? CHECKPOINT_DECISION.Apply : CHECKPOINT_DECISION.Skip;
    case APPLY_CHECKPOINTS.OnCadence:
      return overThreshold || quantizedCoverTurns(input.coveredTurns, input.keepRecentTurns) >= CADENCE_MIN_TURNS
        ? CHECKPOINT_DECISION.Apply
        : CHECKPOINT_DECISION.Skip;
    default:
      return input.policy satisfies never;
  }
}
