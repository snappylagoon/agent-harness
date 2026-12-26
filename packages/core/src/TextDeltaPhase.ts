/**
 * The optional phase a streamed text delta carries: the author of the text said it is commentary (said while
 * working, beside tools) or the final answer. The values are the wire strings of the app-server protocol and of
 * `model.delta`; a delta without a phase is legacy text that reads as the final answer.
 */
export const TextDeltaPhase = {
  Commentary: "commentary",
  FinalAnswer: "final_answer",
} as const;
export type TextDeltaPhase = (typeof TextDeltaPhase)[keyof typeof TextDeltaPhase];

export const TEXT_DELTA_PHASES = [TextDeltaPhase.Commentary, TextDeltaPhase.FinalAnswer] as const;

/** One wire value as a phase, or null for a missing or unknown value (which keeps the legacy reading). */
export function textDeltaPhaseOf(value: unknown): TextDeltaPhase | null {
  return value === TextDeltaPhase.Commentary || value === TextDeltaPhase.FinalAnswer ? value : null;
}
