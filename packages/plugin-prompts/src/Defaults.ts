import { AiPromptSchema } from "@agent-harness/core/Prompt";
import { type AiPrompt, OPERATION_PROMPT_IDS, type OperationPromptId } from "@agent-harness/core";
import * as Prompts from "@agent-harness/core/operations/Prompts";

/**
 * The ids of the prompts the configuration may replace, from the operations' table (`core/src/operations/Names.ts`):
 * `op_<aspect>_<operation>` unless the table names another (the permission check reads `op_decide`). A file in
 * `config/prompts` is named `<id>.md`, and the `prompts` registry is keyed by id.
 */
export const PROMPT_OPERATIONS: readonly OperationPromptId[] = OPERATION_PROMPT_IDS;
export type PromptOperation = OperationPromptId;

export function isPromptOperation(name: string): name is PromptOperation {
  return (PROMPT_OPERATIONS as readonly string[]).includes(name);
}

/** The built-in prompt with id `operation`: the export of `operations/Prompts.ts` whose own name it is; `null` when this build has none for it. */
export function builtinPrompt(operation: PromptOperation): AiPrompt | null {
  for (const value of Object.values(Prompts)) {
    const parsed = AiPromptSchema.safeParse(value);
    if (parsed.success && parsed.data.name === operation) {
      return parsed.data;
    }
  }
  return null;
}

/** Every built-in prompt this build has, by operation. */
export function builtinPrompts(): Readonly<Partial<Record<PromptOperation, AiPrompt>>> {
  const out: Partial<Record<PromptOperation, AiPrompt>> = {};
  for (const operation of PROMPT_OPERATIONS) {
    const prompt = builtinPrompt(operation);
    if (prompt !== null) {
      out[operation] = prompt;
    }
  }
  return out;
}
