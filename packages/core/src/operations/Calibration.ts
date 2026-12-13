/**
 * Pure aggregation over shadow attempts and the decided answer they are compared with: agreement, calibration bins, latency and
 * cost. The repository maps rows into `CalibrationSample`s; nothing here reads a database.
 */

export type CalibrationSample = {
  /** What the shadow executor answered; undefined or null when it abstained. */
  readonly shadowValue: unknown;
  /** What the decided (non-shadow) attempt answered; undefined when the run decided nothing. */
  readonly decidedValue: unknown;
  /** The shadow executor's confidence; null or undefined when it gave none. */
  readonly confidence?: number | null;
  readonly latencyMs?: number | null;
  readonly cost?: number | null;
};

/** A stable JSON form: object keys sorted, so equal values compare equal whatever their key order. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Two values agree when their stable JSON is equal. */
export function valuesAgree(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b);
}

export type AgreementReport = { readonly agree: number; readonly disagree: number; readonly abstain: number; readonly rate: number | null };

/** Agreement of shadow answers with the decided one: abstain is a shadow with no answer; rate is agree over agree + disagree. */
export function agreementOf(samples: readonly CalibrationSample[]): AgreementReport {
  let agree = 0;
  let disagree = 0;
  let abstain = 0;
  for (const sample of samples) {
    if (sample.decidedValue === undefined) {
      continue;
    }
    if (sample.shadowValue === undefined || sample.shadowValue === null) {
      abstain += 1;
    } else if (valuesAgree(sample.shadowValue, sample.decidedValue)) {
      agree += 1;
    } else {
      disagree += 1;
    }
  }
  const answered = agree + disagree;
  return { agree, disagree, abstain, rate: answered === 0 ? null : agree / answered };
}

export type CalibrationBin = { readonly lower: number; readonly upper: number; readonly n: number; readonly meanConfidence: number | null; readonly agreementRate: number | null };

/**
 * Calibration: samples with a confidence and both answers, in `bins` equal bins over 0..1 (a confidence of 1 falls in the last
 * bin). Samples with no confidence, no shadow answer or no decided answer are left out.
 */
export function calibrationBins(samples: readonly CalibrationSample[], bins = 10): CalibrationBin[] {
  const count = Math.max(1, Math.floor(bins));
  const groups: { confidence: number[]; agreed: number }[] = Array.from({ length: count }, () => ({ confidence: [], agreed: 0 }));
  for (const sample of samples) {
    const confidence = sample.confidence;
    if (typeof confidence !== "number" || Number.isNaN(confidence) || sample.decidedValue === undefined || sample.shadowValue === undefined || sample.shadowValue === null) {
      continue;
    }
    const group = groups[Math.min(count - 1, Math.max(0, Math.floor(confidence * count)))]!;
    group.confidence.push(confidence);
    if (valuesAgree(sample.shadowValue, sample.decidedValue)) {
      group.agreed += 1;
    }
  }
  return groups.map((group, index) => ({
    lower: index / count,
    upper: (index + 1) / count,
    n: group.confidence.length,
    meanConfidence: group.confidence.length === 0 ? null : group.confidence.reduce((a, b) => a + b, 0) / group.confidence.length,
    agreementRate: group.confidence.length === 0 ? null : group.agreed / group.confidence.length,
  }));
}

/** The p-th percentile (0..1) by nearest rank; null for no values. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

export type LatencyAndCost = { readonly n: number; readonly p50: number | null; readonly p95: number | null; readonly cost: number };

export function latencyAndCostOf(samples: readonly Pick<CalibrationSample, "latencyMs" | "cost">[]): LatencyAndCost {
  const latencies = samples.map((sample) => sample.latencyMs).filter((value): value is number => typeof value === "number");
  return {
    n: samples.length,
    p50: percentile(latencies, 0.5),
    p95: percentile(latencies, 0.95),
    cost: samples.reduce((total, sample) => total + (sample.cost ?? 0), 0),
  };
}
