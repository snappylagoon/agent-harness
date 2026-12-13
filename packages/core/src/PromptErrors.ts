/**
 * What a request to read or change an operation prompt is refused with (docs/HOST.md, "Editing the operation prompts"). The host and the protocol share
 * these words, so they are spelled once here. Each is a row of the protocol's error table (`packages/protocol/src/wire/Errors.ts`).
 */
export const PromptErrorCode = {
  /** The id is not one of the operation prompts (`op_title`, `op_summarize` ...). */
  NotFound: "prompt_not_found",
  /** The text does not parse or does not fit the operation: nothing was written. The message is the plugin's own refusal. */
  Invalid: "prompt_invalid",
  /** The host keeps no folder of prompt overrides (`promptsDir`). */
  NotConfigured: "prompts_not_configured",
} as const;
export type PromptErrorCode = (typeof PromptErrorCode)[keyof typeof PromptErrorCode];
