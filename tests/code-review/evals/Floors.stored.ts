import type { Floors } from "./Floors";
import { EvalStage } from "./Types";

/**
 * The committed floors. They came from two runs of the scripted pipeline (`floorsFrom([run, run])`; the pipeline is deterministic,
 * so both runs are equal). Update them by hand, with the reason, only when a case or the scripted pipeline changes on purpose.
 * 9 Flag cases: one is missed by the model, one is mis-anchored, one is lost to the filter, one to the verifier, one is below the bar.
 */
export const STORED_FLOORS: Floors = {
  stages: {
    [EvalStage.Found]: 8,
    [EvalStage.Anchored]: 7,
    [EvalStage.SurvivedFilter]: 6,
    [EvalStage.SurvivedVerify]: 5,
    [EvalStage.BlockedGate]: 4,
  },
  falsePositives: 0,
};
