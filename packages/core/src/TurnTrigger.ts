export const TurnTrigger = {
  JobResult: "job_result",
} as const;
export type TurnTrigger = (typeof TurnTrigger)[keyof typeof TurnTrigger];
