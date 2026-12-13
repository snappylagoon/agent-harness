/** The delivery retry schedule: the wait after failed attempt n, with jitter. */

export const WEBHOOK_RETRY_SCHEDULE_MS = [5_000, 30_000, 300_000, 1_800_000, 7_200_000, 21_600_000] as const;
/** One first attempt plus one retry per schedule entry. */
export const WEBHOOK_MAX_ATTEMPTS = WEBHOOK_RETRY_SCHEDULE_MS.length + 1;
/** A subscription whose failures run longer than this is disabled. */
export const AUTO_DISABLE_AFTER_MS = 24 * 60 * 60 * 1000;
export const JITTER_RATIO = 0.2;

export type Random = () => number;

/** The wait before attempt `attempt + 1` (attempt starts at 1), +-20 % around the schedule; the last entry repeats. */
export function nextDelay(attempt: number, random: Random = Math.random): number {
  const index = Math.min(Math.max(attempt, 1) - 1, WEBHOOK_RETRY_SCHEDULE_MS.length - 1);
  const base = WEBHOOK_RETRY_SCHEDULE_MS[index] ?? 0;
  return Math.round(base * (1 + JITTER_RATIO * (2 * random() - 1)));
}

/** The whole jittered schedule, for the consumer's `retryDelaysMs`. */
export function retrySchedule(random: Random = Math.random): number[] {
  return WEBHOOK_RETRY_SCHEDULE_MS.map((_, i) => nextDelay(i + 1, random));
}
