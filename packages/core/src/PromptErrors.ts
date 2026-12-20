export const PromptErrorCode = {
  NotFound: "prompt_not_found",
  Invalid: "prompt_invalid",
  NotConfigured: "prompts_not_configured",
} as const;
export type PromptErrorCode = (typeof PromptErrorCode)[keyof typeof PromptErrorCode];
