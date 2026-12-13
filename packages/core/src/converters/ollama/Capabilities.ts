/**
 * What a model served by Ollama passes, from what `/api/show` declared for it. `thinking` is a boolean on most models
 * and a list of level strings on others (gpt-oss: low, medium, high), so the request carries the level the model names.
 */

import { ChatPartType, StructuredOutputs } from "../Converter";
import type { ConverterCapabilities, ModelRef } from "../Converter";
import { Param } from "../Policy";

/** How a model takes `think`: not at all, as a boolean, or as one of these level strings. */
export type OllamaThinking = "none" | "boolean" | readonly string[];

export type OllamaModelFacts = {
  readonly tools: boolean;
  readonly vision: boolean;
  readonly thinking: OllamaThinking;
};

/** What is assumed of a model `/api/show` has not been asked about: it can do everything, thinking as a boolean. */
export const UNKNOWN_FACTS: OllamaModelFacts = { tools: true, vision: true, thinking: "boolean" };

/** Looks up what is known of a model; `undefined` when nothing is. */
export type OllamaFactsOf = (modelId: string) => OllamaModelFacts | undefined;

const SAMPLING: readonly string[] = [
  Param.Temperature,
  Param.TopP,
  Param.TopK,
  Param.MinP,
  Param.FrequencyPenalty,
  Param.PresencePenalty,
  Param.RepetitionPenalty,
  Param.MaxTokens,
  Param.MaxCompletionTokens,
  Param.Seed,
  Param.Stop,
  Param.ResponseFormat,
  Param.StructuredOutputs,
];

/** Ollama's `/api/chat` takes temperatures from 0 to 2. */
const TEMPERATURE = { min: 0, max: 2 } as const;

export function ollamaCapabilities(model: ModelRef, factsOf: OllamaFactsOf = () => undefined): ConverterCapabilities {
  const facts = factsOf(model.id) ?? UNKNOWN_FACTS;
  const supported = new Set<string>(SAMPLING);
  if (facts.tools) {
    supported.add(Param.Tools);
    supported.add(Param.ToolChoice);
  }
  const thinks = facts.thinking !== "none";
  if (thinks) {
    supported.add(Param.Reasoning);
    supported.add(Param.ReasoningEffort);
  }
  const levels = Array.isArray(facts.thinking) ? new Set<string>(facts.thinking as readonly string[]) : undefined;
  const inputParts = new Set<ChatPartType>([ChatPartType.Text, ChatPartType.File]);
  if (facts.vision) {
    inputParts.add(ChatPartType.Image);
  }
  return {
    supportedParameters: supported,
    detail: {
      temperature: TEMPERATURE,
      structuredOutputs: StructuredOutputs.Native,
      // `/api/chat` has no tool_choice: `auto` is the default and `none` is sending no tools; a forced call is refused.
      ...(facts.tools ? { toolChoice: new Set(["auto", "none"] as const) } : {}),
      inputParts,
      ...(thinks
        ? { reasoning: { ...(levels === undefined ? {} : { efforts: levels }), budget: false, canDisable: levels === undefined, alwaysOn: levels !== undefined } }
        : {}),
    },
  };
}
