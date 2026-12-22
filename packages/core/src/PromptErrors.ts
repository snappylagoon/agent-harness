export const PromptErrorCode = {
  NotFound: "prompt_not_found",
  Invalid: "prompt_invalid",
  NotConfigured: "prompts_not_configured",
} as const;
export type PromptErrorCode = (typeof PromptErrorCode)[keyof typeof PromptErrorCode];

export const UserPromptErrorCode = {
  NotFound: "user_prompt_not_found",
  Invalid: "user_prompt_invalid",
  Exists: "user_prompt_exists",
  ReadOnly: "user_prompt_read_only",
  NotConfigured: "user_prompts_not_configured",
} as const;
export type UserPromptErrorCode = (typeof UserPromptErrorCode)[keyof typeof UserPromptErrorCode];

/** The most bytes one of the two system prompt files may hold (`system_prompt.set`). */
export const SYSTEM_PROMPT_MAX_BYTES = 64 * 1024;

export const SystemPromptErrorCode = {
  NotConfigured: "system_prompt_not_configured",
  TooLarge: "system_prompt_too_large",
  Invalid: "system_prompt_invalid",
} as const;
export type SystemPromptErrorCode = (typeof SystemPromptErrorCode)[keyof typeof SystemPromptErrorCode];

/** How many versions of the two system prompt texts are kept, newest first; a ninth save drops the oldest (`system_prompt.get` `versions`). */
export const SYSTEM_PROMPT_HISTORY_LIMIT = 8;

/** The version that stands for the shipped text: both files absent. It is not stored; it is always there to compare with and restore. */
export const SYSTEM_PROMPT_BUILTIN_VERSION = 0;

/** What made a version of the system prompt texts. */
export const SystemPromptVersionSource = { App: "app" } as const;
export type SystemPromptVersionSource = (typeof SystemPromptVersionSource)[keyof typeof SystemPromptVersionSource];
