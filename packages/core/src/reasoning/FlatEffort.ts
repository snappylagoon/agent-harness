
import { AiReasoningEffort } from "../generation/Settings";
import { ReasoningReplay } from "./Adapter";
import type { AiReasoningAdapter } from "./Adapter";

const NO_REASONING = "none";

export function flatEffortAdapter(family: string): AiReasoningAdapter {
  return {
    family,
    replay: ReasoningReplay.None,
    thinks: (settings) => settings.reasoning !== AiReasoningEffort.Off,
    requestFields(settings) {
      if (settings.reasoning === undefined) {
        return {};
      }
      return { reasoning_effort: settings.reasoning === AiReasoningEffort.Off ? NO_REASONING : settings.reasoning };
    },
  };
}
