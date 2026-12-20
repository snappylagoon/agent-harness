
import type { AiCallError } from "../Errors";
import type { AiResolvedTextSettings } from "../generation/Settings";
import type { AiReasoning } from "../Messages";

export const ReasoningReplay = {
  None: "none",
  Own: "own",
  OwnSigned: "own_signed",
} as const;
export type ReasoningReplay = (typeof ReasoningReplay)[keyof typeof ReasoningReplay];

export type ReasoningFields = Record<string, unknown>;

export type AiReasoningAdapter = {
  readonly family: string;
  readonly replay: ReasoningReplay;
  readonly matchesModelId?: (modelId: string) => boolean;
  thinks(settings: AiResolvedTextSettings): boolean;
  requestFields(settings: AiResolvedTextSettings, options: { readonly display?: string }): ReasoningFields | AiCallError;
};

export function replayable(adapter: AiReasoningAdapter, part: AiReasoning): boolean {
  if (adapter.replay === ReasoningReplay.None) {
    return false;
  }
  if (adapter.replay === ReasoningReplay.Own) {
    return part.origin === null || part.origin === adapter.family;
  }
  const vouched = part.origin === null ? part.signature !== null : part.signature !== null || part.redactedData !== null;
  return vouched && (part.origin === null || part.origin === adapter.family);
}
