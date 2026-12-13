/**
 * Families that take one flat `reasoning_effort` in `additionalModelRequestFields` on Converse (Kimi K3, GLM 5.3), and send
 * back none of the reasoning of earlier turns. Which levels a model honours is its card's (`reasoning.supported_efforts`, checked
 * by the client before the call); this adapter only spells the level the way the wire does.
 *
 * Source of the dialect: the Pi project (pi-mono, MIT), `packages/ai/api/bedrock-converse-stream.ts` and its Bedrock catalogue
 * (`FLAT_REASONING_EFFORT_FAMILIES`), confirmed by `bun run reasoning:matrix` against the models here. Without a value Kimi K3
 * reasons at its maximum, so `off` is sent as `none`.
 */

import { AiReasoningEffort } from "../generation/Settings";
import { ReasoningReplay } from "./Adapter";
import type { AiReasoningAdapter } from "./Adapter";

const NO_REASONING = "none";

export function flatEffortAdapter(family: string): AiReasoningAdapter {
  return {
    family,
    replay: ReasoningReplay.None,
    // Both families reason unasked, so a call with no effort still thinks.
    thinks: (settings) => settings.reasoning !== AiReasoningEffort.Off,
    requestFields(settings) {
      if (settings.reasoning === undefined) {
        return {};
      }
      return { reasoning_effort: settings.reasoning === AiReasoningEffort.Off ? NO_REASONING : settings.reasoning };
    },
  };
}
