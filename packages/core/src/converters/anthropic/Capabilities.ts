import { ChatPartType, StructuredOutputs } from "../Converter";
import type { ConverterCapabilities, ModelRef } from "../Converter";
import { AiReasoningEffort } from "../../generation/Settings";
import { ClaudeGeneration, anthropicProfile } from "./Models";

/** The cache breakpoint limit of the Messages API (the top-level `cache_control` counts as one). */
export const MAX_CACHE_BREAKPOINTS = 4;

const ALWAYS_SUPPORTED = [
  "max_tokens",
  "max_completion_tokens",
  "stop",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "response_format",
  "structured_outputs",
  "strict_tool_schemas",
];
const SAMPLING = ["temperature", "top_p", "top_k"];
const REASONING = ["include_reasoning", "reasoning", "reasoning_effort"];

/** OpenRouter spells "no reasoning" `none`, ours is `off`; `minimal` is taken and sent as `low`. */
const OFF = AiReasoningEffort.Off;

/**
 * What `toProviderRequest` really passes for this model: the set a client is told (`supported_parameters`) and the finer
 * detail behind it. A model whose generation cannot be read from its id supports no reasoning and no sampling knob.
 */
export function anthropicCapabilities(model: ModelRef): ConverterCapabilities {
  const profile = anthropicProfile(model.id);
  const supported = new Set<string>(ALWAYS_SUPPORTED);
  const thinks = profile !== null && profile.generation !== ClaudeGeneration.Retired;
  if (thinks) {
    REASONING.forEach((name) => supported.add(name));
  }
  if (profile?.sampling === true) {
    SAMPLING.forEach((name) => supported.add(name));
  }
  const efforts = profile === null ? undefined : new Set<string>([...[...profile.reasoningEfforts].filter((effort) => effort !== OFF), AiReasoningEffort.Minimal]);
  return {
    supportedParameters: supported,
    detail: {
      ...(profile?.sampling === true ? { temperature: { min: 0, max: 1 } } : {}),
      ...(thinks && profile !== null && efforts !== undefined
        ? { reasoning: { efforts, budget: profile.reasoningBudget, canDisable: profile.generation !== ClaudeGeneration.Always, alwaysOn: profile.generation === ClaudeGeneration.Always } }
        : {}),
      structuredOutputs: StructuredOutputs.Native,
      toolChoice: new Set(["auto", "none", "required", "named"] as const),
      cache: { explicitPointsMax: MAX_CACHE_BREAKPOINTS, ttls: new Set(["5m", "1h"]) },
      inputParts: new Set<ChatPartType>([ChatPartType.Text, ChatPartType.Image, ChatPartType.File]),
      serviceTiers: new Set(["auto", "default", "fast"]),
    },
  };
}
