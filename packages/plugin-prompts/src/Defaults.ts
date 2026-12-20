import { AiPromptSchema } from "@agent-harness/core/Prompt";
import { type AiPrompt, OPERATION_PROMPT_IDS, type OperationPromptId } from "@agent-harness/core";
import * as Prompts from "@agent-harness/core/operations/Prompts";

export const PROMPT_OPERATIONS: readonly OperationPromptId[] = OPERATION_PROMPT_IDS;
export type PromptOperation = OperationPromptId;

export function isPromptOperation(name: string): name is PromptOperation {
  return (PROMPT_OPERATIONS as readonly string[]).includes(name);
}

export function builtinPrompt(operation: PromptOperation): AiPrompt | null {
  for (const value of Object.values(Prompts)) {
    const parsed = AiPromptSchema.safeParse(value);
    if (parsed.success && parsed.data.name === operation) {
      return parsed.data;
    }
  }
  return null;
}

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
