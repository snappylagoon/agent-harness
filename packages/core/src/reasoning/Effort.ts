export const AiReasoningEffort = {
  Off: "off",
  Minimal: "minimal",
  Low: "low",
  Medium: "medium",
  High: "high",
  XHigh: "xhigh",
  Max: "max",
  Ultra: "ultra",
  Persistent: "persistent",
} as const;
export type AiReasoningEffort = (typeof AiReasoningEffort)[keyof typeof AiReasoningEffort];

export const AI_REASONING_EFFORTS: readonly AiReasoningEffort[] = Object.values(AiReasoningEffort);
