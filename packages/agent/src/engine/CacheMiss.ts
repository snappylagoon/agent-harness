
import { AiRole } from "@agent-harness/core/Authoring";
import type { ModelInput } from "../records/ModelInput";
import { emitEvent } from "./Step";
import type { AiGraphStep } from "./Step";
import { AiModelCacheMissSuspectedEvent } from "../events/Kinds";

export function cacheMissSuspected(request: { readonly messages: ModelInput["messages"] }, usage: { readonly cacheReadTokens: number }): boolean {
  return (
    usage.cacheReadTokens === 0 &&
    request.messages.some((message) => message.content.some((part) => part.kind === "cache_point")) &&
    request.messages.some((message) => message.role === AiRole.ASSISTANT)
  );
}

export async function announceCacheMiss(
  step: AiGraphStep,
  request: ModelInput,
  usage: { readonly inputTokens: number; readonly cacheReadTokens: number; readonly cacheWriteTokens: number },
  at: { readonly pass: number; readonly node: string },
): Promise<void> {
  if (!cacheMissSuspected(request, usage)) {
    return;
  }
  try {
    await emitEvent(step, AiModelCacheMissSuspectedEvent, {
      step: at.pass,
      node: at.node,
      model: request.settings.modelId,
      inputTokens: usage.inputTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
    });
  } catch {
  }
}
