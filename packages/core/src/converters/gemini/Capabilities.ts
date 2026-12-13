import { ChatPartType, StructuredOutputs } from "../Converter";
import type { ConverterCapabilities, ModelRef } from "../Converter";
import { GeminiThinking, geminiProfile } from "./Models";

/** `generationConfig.stopSequences` takes at most five. */
export const MAX_STOP_SEQUENCES = 5;

const ALWAYS_SUPPORTED = [
  "max_tokens",
  "max_completion_tokens",
  "stop",
  "seed",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "response_format",
  "structured_outputs",
];
const SAMPLING = ["temperature", "top_p", "top_k"];
const PENALTIES = ["frequency_penalty", "presence_penalty"];
const LOGPROBS = ["logprobs", "top_logprobs"];
const REASONING = ["include_reasoning", "reasoning", "reasoning_effort"];

/** `max` and `xhigh` ask the top of the scale; the converter maps each to what the generation has. */
const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * What `toProviderRequest` really passes for this model. An id that is not a Gemini id gets the plain surface (no sampling
 * knob, no reasoning): the converter does not guess a generation it cannot read.
 */
export function geminiCapabilities(model: ModelRef): ConverterCapabilities {
  const profile = geminiProfile(model.id);
  const supported = new Set<string>(ALWAYS_SUPPORTED);
  if (profile !== null) {
    if (profile.sampling) {
      SAMPLING.forEach((name) => supported.add(name));
    }
    if (profile.penalties) {
      PENALTIES.forEach((name) => supported.add(name));
    }
    if (profile.logprobs) {
      LOGPROBS.forEach((name) => supported.add(name));
    }
    if (profile.thinking !== GeminiThinking.None) {
      REASONING.forEach((name) => supported.add(name));
    }
  }
  const thinks = profile !== null && profile.thinking !== GeminiThinking.None;
  return {
    supportedParameters: supported,
    detail: {
      ...(profile?.sampling === true ? { temperature: { min: 0, max: 2 } } : {}),
      ...(thinks ? { reasoning: { efforts: new Set(EFFORTS), budget: profile.thinking === GeminiThinking.Budget, canDisable: profile.budget?.canDisable ?? true, alwaysOn: false } } : {}),
      structuredOutputs: StructuredOutputs.Native,
      toolChoice: new Set(["auto", "none", "required", "named"] as const),
      inputParts: new Set<ChatPartType>([ChatPartType.Text, ChatPartType.Image, ChatPartType.Audio, ChatPartType.Video, ChatPartType.File]),
      serviceTiers: new Set(["auto", "default", "fast", "priority", "flex"]),
      maxStop: MAX_STOP_SEQUENCES,
    },
  };
}
