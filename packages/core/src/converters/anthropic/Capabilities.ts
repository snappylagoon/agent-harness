import { ChatPartType, StructuredOutputs } from "../Converter";
import type { ConverterCapabilities, ModelRef } from "../Converter";
import { AiReasoningEffort } from "../../generation/Settings";
import { ClaudeGeneration, anthropicProfile } from "./Models";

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

const OFF = AiReasoningEffort.Off;
// A model behind an Anthropic-compatible gateway whose id is not a Claude id: the gateway reads the budget form of thinking at three levels.
// Whether this model reasons at all is decided earlier, from what the gateway probe found; here only the request shape is allowed.
const OPEN_EFFORTS = new Set<string>([AiReasoningEffort.Minimal, AiReasoningEffort.Low, AiReasoningEffort.Medium, AiReasoningEffort.High]);

export function anthropicCapabilities(model: ModelRef): ConverterCapabilities {
  const profile = anthropicProfile(model.id);
  const supported = new Set<string>(ALWAYS_SUPPORTED);
  const thinks = profile !== null && profile.generation !== ClaudeGeneration.Retired;
  if (thinks || profile === null) {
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
      ...(profile === null ? { reasoning: { efforts: OPEN_EFFORTS, budget: true, canDisable: true, alwaysOn: false } } : {}),
      structuredOutputs: StructuredOutputs.Native,
      toolChoice: new Set(["auto", "none", "required", "named"] as const),
      cache: { explicitPointsMax: MAX_CACHE_BREAKPOINTS, ttls: new Set(["5m", "1h"]) },
      inputParts: new Set<ChatPartType>([ChatPartType.Text, ChatPartType.Image, ChatPartType.File]),
      serviceTiers: new Set(["auto", "default", "fast"]),
    },
  };
}
