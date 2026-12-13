/**
 * A cache miss worth a line in the trace: a cache point was on the request, the conversation had an earlier model call
 * (an assistant message is in it), and the provider read nothing back. The first call of a conversation can only write,
 * so it is never reported. A diagnostic only: it is cheap, never throws into the turn and changes nothing.
 */

import { AiRole } from "@agent-harness/core";
import type { ModelInput } from "../records/ModelInput";
import { emitEvent } from "./Step";
import type { AiGraphStep } from "./Step";
import { AiModelCacheMissSuspectedEvent } from "../events/Kinds";

/** Whether `request` carries a cache point and follows an earlier call, so a read of 0 is a miss. */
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
    // a diagnostic never fails a turn
  }
}
