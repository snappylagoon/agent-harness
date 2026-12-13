// What the Converse converter passes for a model. The set a client is told equals what `toBedrockRequest` really sends.
import { claudeProfile } from "../../bindings/bedrock/Claude";
import { AiReasoningEffort } from "../../generation/Settings";
import { ReasoningReplay } from "../../reasoning/Adapter";
import { adapterFor } from "../../reasoning/Registry";
import { ChatPartType, StructuredOutputs } from "../Converter";
import type { ConverterCapabilities, ModelRef } from "../Converter";
import { Param } from "../Policy";

/** Converse takes up to four cache points (system, tools and the history share them). */
export const BEDROCK_CACHE_POINTS_MAX = 4;

const ALWAYS: readonly string[] = [Param.MaxTokens, Param.MaxCompletionTokens, Param.Stop, Param.Tools, Param.ToolChoice, Param.Temperature, Param.TopP];
const REASONING: readonly string[] = [Param.Reasoning, Param.ReasoningEffort, "include_reasoning"];

export function bedrockCapabilities(model: ModelRef): ConverterCapabilities {
  const supported = new Set<string>(ALWAYS);
  const profile = claudeProfile(model.id);
  const thinks = profile !== null && profile.reasoningEfforts.size > 0;
  if (thinks) {
    REASONING.forEach((name) => supported.add(name));
  }
  const canDisable = profile?.reasoningEfforts.has(AiReasoningEffort.Off) ?? false;
  return {
    supportedParameters: supported,
    detail: {
      temperature: { min: 0.1, max: 1 },
      ...(thinks && profile !== null
        ? {
            reasoning: {
              efforts: new Set<string>([...profile.reasoningEfforts].filter((effort) => effort !== AiReasoningEffort.Off)),
              budget: profile.reasoningBudget,
              canDisable,
              alwaysOn: !canDisable,
            },
          }
        : {}),
      structuredOutputs: StructuredOutputs.None,
      toolChoice: new Set(["auto", "required", "named"] as const),
      ...(adapterFor({ modelId: model.id }).replay === ReasoningReplay.OwnSigned ? { cache: { explicitPointsMax: BEDROCK_CACHE_POINTS_MAX, ttls: new Set(["5m", "1h"]) } } : {}),
      inputParts: new Set<ChatPartType>([ChatPartType.Text, ChatPartType.Image, ChatPartType.Video, ChatPartType.File]),
    },
  };
}
