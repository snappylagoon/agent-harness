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

/** The effort a value names, or undefined: the check without a schema, for browser code that must not bundle zod. */
export const aiReasoningEffortOf = (value: unknown): AiReasoningEffort | undefined => AI_REASONING_EFFORTS.find((effort) => effort === value);
