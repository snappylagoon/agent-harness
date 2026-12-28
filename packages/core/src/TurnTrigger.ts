export const TurnTrigger = {
  JobResult: "job_result",
  RestartContinuation: "restart_continuation",
} as const;
export type TurnTrigger = (typeof TurnTrigger)[keyof typeof TurnTrigger];
