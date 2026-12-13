/**
 * Choosing a `high` threshold for a precision target, from labelled samples. Pure: the evaluation script feeds it the scores a reranker
 * gave to candidates a person (or the LLM leg) judged, and puts the answer in the rerank entry's `high` and `precision_target`.
 */

/** One scored candidate: the score the reranker gave it, and whether it was a right pick. */
export type PrecisionSample = { readonly score: number; readonly relevant: boolean };

/**
 * The lowest threshold whose picks (the samples scoring at or above it) are right at least `target` of the time, or null when no
 * threshold reaches the target (or there are no samples). The lowest is the one that keeps the most picks at that precision; a
 * threshold is always one of the scores, so every pick it keeps was seen. A target outside 0..1, or a score that is not a finite
 * number, is a caller's mistake and throws.
 */
export function thresholdForPrecision(samples: readonly PrecisionSample[], target: number): number | null {
  if (!(target >= 0 && target <= 1)) {
    throw new RangeError(`a precision target is between 0 and 1, not ${target}`);
  }
  if (samples.some((sample) => !Number.isFinite(sample.score))) {
    throw new RangeError("a sample's score is a finite number");
  }
  const sorted = [...samples].sort((a, b) => b.score - a.score);
  let best: number | null = null;
  let right = 0;
  let seen = 0;
  for (let at = 0; at < sorted.length; at += 1) {
    const sample = sorted[at] as PrecisionSample;
    seen += 1;
    right += sample.relevant ? 1 : 0;
    // ties are taken whole: a threshold keeps every sample at its score
    const next = sorted[at + 1];
    if (next !== undefined && next.score === sample.score) {
      continue;
    }
    if (right / seen >= target) {
      best = sample.score;
    }
  }
  return best;
}
