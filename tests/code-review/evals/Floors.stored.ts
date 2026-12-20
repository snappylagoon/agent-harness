import type { Floors } from "./Floors";
import { EvalStage } from "./Types";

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
