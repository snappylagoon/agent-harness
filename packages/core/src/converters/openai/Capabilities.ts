/**
 * What a model behind an OpenAI-shaped endpoint passes. Chat Completions never returns reasoning text, only
 * `reasoning_tokens`: replayable or summarised reasoning comes through the Responses API, a separate converter. So a model
 * declares `reasoning` here only when the server takes `reasoning_effort` (the effort is honoured, the text is not returned).
 * OpenRouter takes the whole chat shape, so its capabilities are the whole `Parameter` set minus what the model lacks.
 */

import { ChatPartType, StructuredOutputs } from "../Converter";
import type { ConverterCapabilities, ModelRef } from "../Converter";
import { Param } from "../Policy";
import { OpenAiFlavour } from "./OpenAiWire";

export type OpenAiModelFacts = {
  /** The `reasoning_effort` values the model takes; none when it does not reason. */
  readonly reasoningEfforts?: ReadonlySet<string>;
  readonly vision?: boolean;
  readonly audio?: boolean;
  readonly tools?: boolean;
  /** `developer` is the role of o-series and gpt-5 models; older ones take `system`. */
  readonly developerRole?: boolean;
};

export type OpenAiFactsOf = (modelId: string) => OpenAiModelFacts | undefined;

const OPENAI_PARAMETERS: readonly string[] = [
  Param.Temperature,
  Param.TopP,
  Param.FrequencyPenalty,
  Param.PresencePenalty,
  Param.LogitBias,
  Param.Logprobs,
  Param.TopLogprobs,
  Param.Seed,
  Param.Stop,
  Param.MaxTokens,
  Param.MaxCompletionTokens,
  Param.ResponseFormat,
  Param.StructuredOutputs,
];

/** What only OpenRouter takes, on top of the OpenAI set. */
const OPENROUTER_EXTRAS: readonly string[] = [Param.TopK, Param.MinP, Param.TopA, Param.RepetitionPenalty];

/** The `service_tier` values OpenAI takes; `ultrafast` has no equivalent. */
export const OPENAI_SERVICE_TIERS: ReadonlySet<string> = new Set(["auto", "default", "flex", "priority", "scale"]);

export function openAiCapabilities(model: ModelRef, flavour: OpenAiFlavour, factsOf: OpenAiFactsOf = () => undefined): ConverterCapabilities {
  const facts = factsOf(model.id) ?? {};
  const supported = new Set<string>(OPENAI_PARAMETERS);
  if (flavour === OpenAiFlavour.OpenRouter) {
    for (const param of OPENROUTER_EXTRAS) {
      supported.add(param);
    }
  }
  const tools = facts.tools !== false;
  if (tools) {
    supported.add(Param.Tools);
    supported.add(Param.ToolChoice);
    supported.add(Param.ParallelToolCalls);
  }
  const efforts = facts.reasoningEfforts;
  const reasons = efforts !== undefined && efforts.size > 0;
  if (reasons || flavour === OpenAiFlavour.OpenRouter) {
    supported.add(Param.Reasoning);
    supported.add(Param.ReasoningEffort);
  }
  const parts = new Set<ChatPartType>([ChatPartType.Text, ChatPartType.File]);
  if (facts.vision !== false) {
    parts.add(ChatPartType.Image);
  }
  if (facts.audio === true || flavour === OpenAiFlavour.OpenRouter) {
    parts.add(ChatPartType.Audio);
  }
  if (flavour === OpenAiFlavour.OpenRouter) {
    parts.add(ChatPartType.Video);
  }
  return {
    supportedParameters: supported,
    detail: {
      temperature: { min: 0, max: 2 },
      structuredOutputs: StructuredOutputs.Native,
      ...(tools ? { toolChoice: new Set(["auto", "none", "required", "named"] as const) } : {}),
      inputParts: parts,
      ...(reasons ? { reasoning: { efforts: efforts as ReadonlySet<string>, budget: false, canDisable: true, alwaysOn: false } } : {}),
      ...(flavour === OpenAiFlavour.OpenRouter ? { reasoning: { budget: true, canDisable: true, alwaysOn: false } } : {}),
      serviceTiers: OPENAI_SERVICE_TIERS,
      maxStop: 4,
    },
  };
}
