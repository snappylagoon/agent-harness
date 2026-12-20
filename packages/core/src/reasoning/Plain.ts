
import { requestError } from "../bindings/Errors";
import { AiErrorCode } from "../ErrorCodes";
import { AiReasoningEffort } from "../generation/Settings";
import { ReasoningReplay } from "./Adapter";
import type { AiReasoningAdapter } from "./Adapter";

export function plainAdapter(family: string, options: { readonly replay?: ReasoningReplay } = {}): AiReasoningAdapter {
  return {
    family,
    replay: options.replay ?? ReasoningReplay.None,
    thinks: (settings) => settings.reasoning !== undefined && settings.reasoning !== AiReasoningEffort.Off,
    requestFields(settings) {
      if (settings.reasoning !== undefined || settings.reasoningBudgetTokens !== undefined) {
        return requestError(
          AiErrorCode.UnsupportedSetting,
          `no reasoning dialect for ${JSON.stringify(settings.modelId)} (${family}); reasoning is refused`,
        );
      }
      return {};
    },
  };
}
