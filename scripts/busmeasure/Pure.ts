
export type Backend = "libsql" | "postgres";

export type MeasureArgs = {
  quick: boolean;
  backends: Backend[];
  stepTimeoutMs: number;
  pgStartMs: number;
};

export type ParsedMeasure = { ok: true; args: MeasureArgs } | { ok: false; error: string };

export const DEFAULT_STEP_TIMEOUT_MS = 100_000;
export const DEFAULT_PG_START_MS = 90_000;

export function parseArgs(argv: readonly string[]): ParsedMeasure {
  const args: MeasureArgs = { quick: false, backends: ["libsql", "postgres"], stepTimeoutMs: DEFAULT_STEP_TIMEOUT_MS, pgStartMs: DEFAULT_PG_START_MS };
  for (const raw of argv) {
    const eq = raw.indexOf("=");
    const name = eq < 0 ? raw : raw.slice(0, eq);
    const value = eq < 0 ? undefined : raw.slice(eq + 1);
    if (name === "--quick" && value === undefined) args.quick = true;
    else if (name === "--backend" && (value === "libsql" || value === "postgres")) args.backends = [value];
    else if (name === "--step-timeout-ms" && value !== undefined && /^[1-9]\d*$/.test(value)) args.stepTimeoutMs = Number.parseInt(value, 10);
    else if (name === "--pg-start-ms" && value !== undefined && /^[1-9]\d*$/.test(value)) args.pgStartMs = Number.parseInt(value, 10);
    else return { ok: false, error: `unknown or invalid argument: ${raw}` };
  }
  return { ok: true, args };
}

export type Plan = {
  users: number;
  eventsPerUserPerSec: number;
  latencyEvents: number;
  latencyGapMs: number;
  amplificationSeconds: number;
  debounceMs: number;
  sessions: number;
  throughputRates: number[];
  throughputSeconds: number;
  scalingSubscribers: number[];
  scalingEvents: number;
  scalingEventsPerSec: number;
  notificationRecipients: number[];
};

export function planOf(quick: boolean): Plan {
  return quick
    ? { users: 4, eventsPerUserPerSec: 5, latencyEvents: 6, latencyGapMs: 50, amplificationSeconds: 1, debounceMs: 200, sessions: 3, throughputRates: [20, 50], throughputSeconds: 1, scalingSubscribers: [6, 12], scalingEvents: 3, scalingEventsPerSec: 10, notificationRecipients: [1, 3] }
    : { users: 20, eventsPerUserPerSec: 5, latencyEvents: 60, latencyGapMs: 100, amplificationSeconds: 10, debounceMs: 200, sessions: 5, throughputRates: [50, 100, 200, 350, 500], throughputSeconds: 5, scalingSubscribers: [50, 200], scalingEvents: 10, scalingEventsPerSec: 10, notificationRecipients: [1, 3, 10, 20] };
}

export type Stats = { count: number; p50: number; p95: number; max: number };

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1] as number;
}

export function statsOf(values: readonly number[]): Stats {
  return { count: values.length, p50: percentile(values, 50), p95: percentile(values, 95), max: values.length === 0 ? Number.NaN : Math.max(...values) };
}

export function formatStep(elapsedMs: number, step: string, text: string): string {
  return `[${(elapsedMs / 1000).toFixed(1).padStart(6)}s] ${step}: ${text}`;
}

export const round = (value: number, digits = 1): number => (Number.isFinite(value) ? Number(value.toFixed(digits)) : value);

export const Verdict = { Reconsider: "Reconsider", NotReached: "not reached", NotMeasured: "not measured" } as const;
export type VerdictValue = (typeof Verdict)[keyof typeof Verdict];

export const Thresholds = { latencyP95Ms: 250, readP95Ms: 250, throughputPerSec: 500, lagMs: 1000, fanoutP95Ms: 1000 } as const;

const over = (value: number, limit: number): boolean => Number.isFinite(value) && value > limit;

export const latencyVerdict = (p95: number): VerdictValue => (over(p95, Thresholds.latencyP95Ms) ? Verdict.Reconsider : Verdict.NotReached);

export const amplificationVerdict = (readP95: number): VerdictValue => (over(readP95, Thresholds.readP95Ms) ? Verdict.Reconsider : Verdict.NotReached);

export const throughputVerdict = (sustainedPerSec: number, lagP95Ms: number): VerdictValue =>
  sustainedPerSec >= Thresholds.throughputPerSec && over(lagP95Ms, Thresholds.lagMs) ? Verdict.Reconsider : Verdict.NotReached;

export const scalingVerdict = (subscribers: number, fanoutP95Ms: number): VerdictValue =>
  subscribers >= 200 && over(fanoutP95Ms, Thresholds.fanoutP95Ms) ? Verdict.Reconsider : Verdict.NotReached;
