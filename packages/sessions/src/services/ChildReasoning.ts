import { AiDelegateRefused } from "@agent-harness/agent";
import { AiAgentConfigSchema } from "@agent-harness/agent/records/AgentConfig";
import { AiErrorCode, isResolvedModel } from "@agent-harness/core";
import type { AiClient } from "@agent-harness/core/Client";
import { adaptReasoningEffort, aiReasoningEffortOf } from "@agent-harness/core/ModelSelection";

/** Explicit selection wins; omission inherits only while the parent's model is retained. */
export async function childReasoningSelection(input: {
  readonly model?: string;
  readonly reasoning?: unknown;
  readonly parentModel: string | null;
  readonly parentReasoning: string | null;
  readonly inherit: boolean;
  readonly defaultModel: string;
}, client: Pick<AiClient, "resolve">) {
  const model = input.model ?? (input.inherit ? input.parentModel : null);
  const switchingModel = input.model !== undefined && input.model !== input.parentModel;
  const reasoning = input.reasoning !== undefined
    ? aiReasoningEffortOf(input.reasoning)
    : input.inherit && !switchingModel ? input.parentReasoning : null;
  if (input.reasoning !== undefined) {
    if (reasoning == null) {
      throw new AiDelegateRefused(AiErrorCode.InvalidInput, "reasoning: give a recognized reasoning effort, or leave it out");
    }
    const target = model ?? input.defaultModel;
    const resolved = await client.resolve(target);
    if (!isResolvedModel(resolved)) {
      throw new AiDelegateRefused(resolved.code, `reasoning: could not validate model '${target}': ${resolved.message}`);
    }
    if (adaptReasoningEffort(reasoning, resolved.capabilities.input.reasoning) === undefined) {
      throw new AiDelegateRefused(AiErrorCode.UnsupportedSetting, `reasoning: model '${target}' does not support '${reasoning}'`);
    }
  }
  const text = {
    ...(model === null ? {} : { model }),
    ...(reasoning == null ? {} : { reasoning }),
  };
  // Parse once before creating anything; never recover by silently dropping reasoning.
  const generation = Object.keys(text).length === 0 ? undefined : AiAgentConfigSchema.parse({ generation: { text } }).generation;
  return { model, reasoning: reasoning ?? null, generation };
}
