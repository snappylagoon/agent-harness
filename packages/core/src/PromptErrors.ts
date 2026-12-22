export const PromptErrorCode = {
  NotFound: "prompt_not_found",
  Invalid: "prompt_invalid",
  NotConfigured: "prompts_not_configured",
} as const;
export type PromptErrorCode = (typeof PromptErrorCode)[keyof typeof PromptErrorCode];

/** The most bytes one of the two system prompt files may hold (`system_prompt.set`). */
export const SYSTEM_PROMPT_MAX_BYTES = 64 * 1024;

export const SystemPromptErrorCode = {
  NotConfigured: "system_prompt_not_configured",
  TooLarge: "system_prompt_too_large",
  Invalid: "system_prompt_invalid",
} as const;
export type SystemPromptErrorCode = (typeof SystemPromptErrorCode)[keyof typeof SystemPromptErrorCode];
