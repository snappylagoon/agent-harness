/**
 * The pure parts of the bus measurement (scripts/BusMeasure.ts, docs/specs/reports/2026-12-15-events-bus-measurement.md): arguments,
 * percentiles, the step line, the run plan and the verdict of each section 10 criterion of docs/specs/2026-12-14-events-pubsub-gaps-plan.md.
 * No clock, no disk, no database: tests/scripts/BusMeasure.test.ts tables them.
 */

export type Backend = "libsql" | "postgres";

export type MeasureArgs = {
  quick: boolean;
  backends: Backend[];
  /** Per-section budget (ms): a section that runs longer prints `STALE: <step>` and the run exits non-zero. */
  stepTimeoutMs: number;
  /** How long the embedded PostgreSQL may take to start before the backend is SKIPPED (ms). */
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

/** The sizes of one run: the full run of the plan (20 users, 5 events/s each, steps up to 500 events/s) or the small one for tests. */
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

/** The nearest-rank percentile (`p` in 0..100) of the values; NaN for none. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1] as number;
}

export function statsOf(values: readonly number[]): Stats {
  return { count: values.length, p50: percentile(values, 50), p95: percentile(values, 95), max: values.length === 0 ? Number.NaN : Math.max(...values) };
}

/** One stdout and log line per step: `[  12.3s] backend/section: text`. */
export function formatStep(elapsedMs: number, step: string, text: string): string {
  return `[${(elapsedMs / 1000).toFixed(1).padStart(6)}s] ${step}: ${text}`;
}

export const round = (value: number, digits = 1): number => (Number.isFinite(value) ? Number(value.toFixed(digits)) : value);

export const Verdict = { Reconsider: "Reconsider", NotReached: "not reached", NotMeasured: "not measured" } as const;
export type VerdictValue = (typeof Verdict)[keyof typeof Verdict];

/** Section 10 thresholds of the plan (starting points). */
export const Thresholds = { latencyP95Ms: 250, readP95Ms: 250, throughputPerSec: 500, lagMs: 1000, fanoutP95Ms: 1000 } as const;

const over = (value: number, limit: number): boolean => Number.isFinite(value) && value > limit;

/** Commit-to-delivery: reconsider when p95 is over 250 ms (on PostgreSQL with NOTIFY). */
export const latencyVerdict = (p95: number): VerdictValue => (over(p95, Thresholds.latencyP95Ms) ? Verdict.Reconsider : Verdict.NotReached);

/** Refetch amplification: the proxy is the p95 of one re-read at 20 users x 5 events/s (the API latency a user would see). */
export const amplificationVerdict = (readP95: number): VerdictValue => (over(readP95, Thresholds.readP95Ms) ? Verdict.Reconsider : Verdict.NotReached);

/** Throughput: sustained at or over 500 events/s with a consumer lag over 1 s. */
export const throughputVerdict = (sustainedPerSec: number, lagP95Ms: number): VerdictValue =>
  sustainedPerSec >= Thresholds.throughputPerSec && over(lagP95Ms, Thresholds.lagMs) ? Verdict.Reconsider : Verdict.NotReached;

/** Client count: reconsider when the p95 of the fan-out of one event (every subscriber's canSee read) is over 1 s at 200 or more subscribers. */
export const scalingVerdict = (subscribers: number, fanoutP95Ms: number): VerdictValue =>
  subscribers >= 200 && over(fanoutP95Ms, Thresholds.fanoutP95Ms) ? Verdict.Reconsider : Verdict.NotReached;
