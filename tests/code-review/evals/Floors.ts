import { EVAL_STAGES } from "./Types";
import type { EvalFunnel, EvalStage } from "./Types";

export interface Floors {
  readonly stages: Readonly<Record<EvalStage, number>>;
  readonly falsePositives: number;
}

export function floorsFrom(runs: readonly EvalFunnel[]): Floors {
  if (runs.length === 0) throw new Error("floorsFrom needs at least one run");
  const stages = Object.fromEntries(EVAL_STAGES.map((s) => [s, Math.min(...runs.map((r) => r.totals.stages[s]))])) as Record<EvalStage, number>;
  return { stages, falsePositives: Math.max(...runs.map((r) => r.totals.falsePositives)) };
}

export function belowFloor(funnel: EvalFunnel, floors: Floors): string[] {
  const out = EVAL_STAGES.filter((s) => funnel.totals.stages[s] < floors.stages[s]).map((s) => `${s}: ${funnel.totals.stages[s]} is below the floor ${floors.stages[s]}`);
  if (funnel.totals.falsePositives > floors.falsePositives) out.push(`false positives: ${funnel.totals.falsePositives} is above the ceiling ${floors.falsePositives}`);
  return out;
}
