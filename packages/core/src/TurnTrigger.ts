/**
 * What started a turn when it was not a person's message (`TurnRequest.metadata.trigger`, then `SessionTurn.trigger`, wire
 * `Turn.trigger`). Spelled once; the protocol package lists the same values for the wire (`TURN_TRIGGERS`) and a test keeps them equal.
 */
export const TurnTrigger = {
  /** A background job's result (a delegate's end) delivered into the conversation. */
  JobResult: "job_result",
} as const;
export type TurnTrigger = (typeof TurnTrigger)[keyof typeof TurnTrigger];
