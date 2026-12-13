import { type AiPrompt, operationPromptId, type OperationId } from "@agent-harness/core";


/**
 * Where an operation's prompt comes from when its session type's settings carry none: the host's configuration
 * (`config/prompts`). `get` is asked at every operation call, so an edit is followed by the next call. `null` means the
 * built-in default applies. The preamble and the answer's schema are added around any prompt by `systemOf`, as before.
 *
 * Asked by **prompt id**: `op_<aspect>_<operation>` unless the table names another (`promptIdOf`: `op_title_generate`, `op_summaries_turn`, `op_decide` ...).
 *
 * Precedence: the operation's `prompt` setting, then the source, then the built-in default.
 */
export interface IPromptSource {
  /** The prompt with id `promptId` (`op_title_generate`, `op_summaries_turn` ...), or `null`. */
  get(promptId: string): AiPrompt | string | null;
}

/** The id of the prompt operation `id` reads: the table's lookup (`title.generate` reads `op_title_generate`, the permission check `op_decide`). */
export function promptIdOf(id: OperationId): string {
  return operationPromptId(id);
}

/** `spec` with the source's prompt for operation `id` filled in when the settings carry none: the one place precedence is decided. */
export function withSourcePrompt<S extends { readonly prompt?: unknown }>(
  spec: S,
  source: IPromptSource | null | undefined,
  id: OperationId,
): S {
  if (spec.prompt !== undefined || source === null || source === undefined) {
    return spec;
  }
  const found = source.get(promptIdOf(id));
  return found === null ? spec : { ...spec, prompt: found };
}
