import { AiPromptSchema, type AiPrompt, OPERATION_PROMPT_IDS, type OperationPromptId, Prompts } from "@agent-harness/plugin-sdk";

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
