
export const OVER_RATIO = 0.7;
export const KEEP_RECENT_TURNS = 2;
export const KEEP_RECENT_BATCHES = 3;

export const DEFAULT_CONTEXT_TOKENS = 200_000;
export const MAX_OUTPUT_DEDUCTION = 0.5;

/** Only the combined window needs reply space. A prompt ceiling already bounds input alone. */
export function compactionBudget(
  window: number | null | undefined,
  prompt: number | null | undefined,
  output: number,
  ratio: number,
  fixed?: number | null,
): number {
  const valid = (value: number | null | undefined): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  if (!valid(window) && !valid(prompt)) {
    if (fixed != null) return fixed;
    window = DEFAULT_CONTEXT_TOKENS;
  }
  const share = valid(window) ? Math.trunc(window * ratio) : Infinity;
  // A large reply allowance must not force a summary at every step.
  const available = share - Math.min(output, Math.trunc(share * MAX_OUTPUT_DEDUCTION));
  return Math.max(1, Math.min(available, valid(prompt) ? Math.trunc(prompt * ratio) : Infinity, fixed ?? Infinity));
}
