
import { requestError } from "../bindings/Errors";
import { claudeProfile, requestFields, thinksByDefault } from "../bindings/bedrock/Claude";
import { AiErrorCode } from "../ErrorCodes";
import { AiReasoningEffort } from "../generation/Settings";
import { ReasoningReplay } from "./Adapter";
import type { AiReasoningAdapter } from "./Adapter";

export const anthropicAdapter: AiReasoningAdapter = {
  family: "anthropic",
  replay: ReasoningReplay.OwnSigned,
  matchesModelId: (modelId) => claudeProfile(modelId) !== null,
  thinks(settings) {
    if (settings.reasoning !== undefined) {
      return settings.reasoning !== AiReasoningEffort.Off;
    }
    const profile = claudeProfile(settings.modelId);
    return profile !== null && thinksByDefault(profile);
  },
  requestFields(settings, options) {
    const profile = claudeProfile(settings.modelId);
    if (profile === null) {
      return requestError(AiErrorCode.UnsupportedModel, `cannot tell which Claude generation ${JSON.stringify(settings.modelId)} is`);
    }
    return requestFields(profile, settings, options);
  },
};
