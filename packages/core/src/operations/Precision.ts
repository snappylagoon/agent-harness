
export type PrecisionSample = { readonly score: number; readonly relevant: boolean };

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
