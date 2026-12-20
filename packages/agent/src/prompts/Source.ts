import { type AiPrompt, operationPromptId, type OperationId } from "@agent-harness/core";


export interface IPromptSource {
  get(promptId: string): AiPrompt | string | null;
}

export function promptIdOf(id: OperationId): string {
  return operationPromptId(id);
}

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
