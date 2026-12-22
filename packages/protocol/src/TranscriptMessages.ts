export const AiMessageSource = {
  Request: "request",
  Model: "model",
  Tools: "tools",
  Step: "step",
  Repair: "repair",
  Closing: "closing",
  Summary: "summary",
  Steer: "steer",
} as const;
export type AiMessageSource = (typeof AiMessageSource)[keyof typeof AiMessageSource];

export const SUMMARIZED_EXTENSION = "summarized";
export const REPAIR_REQUESTED_EXTENSION = "repair_requested";
export const SUMMARY_FAILED_EXTENSION = "summary_failed";
export const CONTEXT_COMPACTED_EXTENSION = "context_compacted";
