import { AiDelegateRefused } from "@agent-harness/agent";
import { AiAgentConfigSchema } from "@agent-harness/agent/records/AgentConfig";
import { AiErrorCode, isResolvedModel } from "@agent-harness/core";
import type { AiClient } from "@agent-harness/core/Authoring";
import { adaptReasoningEffort, aiReasoningEffortOf } from "@agent-harness/core/ModelSelection";

/** Explicit selection wins; omission inherits only while the parent's model is retained. */
export async function childReasoningSelection(input: {
  readonly model?: string;
  readonly reasoning?: unknown;
  readonly parentModel: string | null;
  readonly parentReasoning: string | null;
  readonly inherit: boolean;
  readonly defaultModel: string;
  readonly validateNative?: (model: string, effort?: string) => Promise<string | null>;
}, client: Pick<AiClient, "resolve">) {
  const inheritedModel = input.model ?? (input.inherit ? input.parentModel : null);
  const model = input.reasoning !== undefined ? inheritedModel ?? input.defaultModel : inheritedModel;
  const switchingModel = input.model !== undefined && input.model !== input.parentModel;
  const reasoning = input.reasoning !== undefined
    ? aiReasoningEffortOf(input.reasoning)
    : input.inherit && !switchingModel ? input.parentReasoning : null;
  if (input.reasoning !== undefined && reasoning == null) {
    throw new AiDelegateRefused(AiErrorCode.InvalidInput, "reasoning: give a recognized reasoning effort, or leave it out");
  }
  if (input.validateNative) {
    if (!model) throw new AiDelegateRefused(AiErrorCode.InvalidInput, "model: select a harness model");
    const refused = await input.validateNative(model, reasoning ?? undefined);
    if (refused !== null) throw new AiDelegateRefused(AiErrorCode.InvalidInput, refused);
  } else if (input.reasoning !== undefined && reasoning != null) {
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

/** A launch override pins model and reasoning together; never inherit this marker. */
export const CHILD_REASONING_OVERRIDE_LABEL = "subagent_reasoning_override";

export function inheritedChildLabels(parent: Readonly<Record<string, string>>, child: Readonly<Record<string, string>>): Record<string, string> {
  const labels = { ...parent };
  if (child.subagent_name) labels.subagent_name = child.subagent_name;
  else delete labels.subagent_name;
  delete labels[CHILD_REASONING_OVERRIDE_LABEL];
  if (child[CHILD_REASONING_OVERRIDE_LABEL] === "true") {
    labels[CHILD_REASONING_OVERRIDE_LABEL] = "true";
    for (const key of ["model", "reasoning"] as const) {
      if (child[key] === undefined) delete labels[key];
      else labels[key] = child[key];
    }
  }
  return labels;
}
