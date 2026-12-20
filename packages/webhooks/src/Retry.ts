
export const WEBHOOK_RETRY_SCHEDULE_MS = [5_000, 30_000, 300_000, 1_800_000, 7_200_000, 21_600_000] as const;
export const WEBHOOK_MAX_ATTEMPTS = WEBHOOK_RETRY_SCHEDULE_MS.length + 1;
export const AUTO_DISABLE_AFTER_MS = 24 * 60 * 60 * 1000;
export const JITTER_RATIO = 0.2;

export type Random = () => number;

export function nextDelay(attempt: number, random: Random = Math.random): number {
  const index = Math.min(Math.max(attempt, 1) - 1, WEBHOOK_RETRY_SCHEDULE_MS.length - 1);
  const base = WEBHOOK_RETRY_SCHEDULE_MS[index] ?? 0;
  return Math.round(base * (1 + JITTER_RATIO * (2 * random() - 1)));
}

export function retrySchedule(random: Random = Math.random): number[] {
  return WEBHOOK_RETRY_SCHEDULE_MS.map((_, i) => nextDelay(i + 1, random));
}
