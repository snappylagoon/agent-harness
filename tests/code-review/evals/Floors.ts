import { EVAL_STAGES } from "./Types";
import type { EvalFunnel, EvalStage } from "./Types";

/** The least a funnel may reach: per stage a minimum of Flag cases, and a ceiling (lower is better) of false positives. */
export interface Floors {
  readonly stages: Readonly<Record<EvalStage, number>>;
  readonly falsePositives: number;
}

/**
 * The floors of several runs: per stage the MINIMUM of the totals (the worst a run reached), and for false positives the MAXIMUM,
 * because a lower count is better so the worst run is the highest.
 */
export function floorsFrom(runs: readonly EvalFunnel[]): Floors {
  if (runs.length === 0) throw new Error("floorsFrom needs at least one run");
  const stages = Object.fromEntries(EVAL_STAGES.map((s) => [s, Math.min(...runs.map((r) => r.totals.stages[s]))])) as Record<EvalStage, number>;
  return { stages, falsePositives: Math.max(...runs.map((r) => r.totals.falsePositives)) };
}

/** The stages that dropped under their floor and the false-positive count that rose over its ceiling; empty when the funnel holds. */
export function belowFloor(funnel: EvalFunnel, floors: Floors): string[] {
  const out = EVAL_STAGES.filter((s) => funnel.totals.stages[s] < floors.stages[s]).map((s) => `${s}: ${funnel.totals.stages[s]} is below the floor ${floors.stages[s]}`);
  if (funnel.totals.falsePositives > floors.falsePositives) out.push(`false positives: ${funnel.totals.falsePositives} is above the ceiling ${floors.falsePositives}`);
  return out;
}
