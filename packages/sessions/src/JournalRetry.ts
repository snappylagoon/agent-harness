/** How long a journal batch waits for a busy database before the turn gives up (a lease timeout is then the cause `database_busy`). */
export const JOURNAL_BUSY_WAIT_MS = 120_000;
/** The first wait after a lease timeout; each next wait doubles. */
export const JOURNAL_BUSY_BACKOFF_MS = 250;
/** The longest single wait between two tries. */
export const JOURNAL_BUSY_BACKOFF_CAP_MS = 5_000;

export type JournalRetryPolicy = {
  /** Total time a batch may wait for a busy database. */
  readonly busyWaitMs: number;
  /** The first wait; it doubles up to `capMs`. */
  readonly backoffMs: number;
  readonly capMs: number;
};

export const journalRetryPolicy: JournalRetryPolicy = {
  busyWaitMs: JOURNAL_BUSY_WAIT_MS,
  backoffMs: JOURNAL_BUSY_BACKOFF_MS,
  capMs: JOURNAL_BUSY_BACKOFF_CAP_MS,
};

/**
 * The wait before the next try, or null when the bound is spent.
 * `attempt` counts the retries already made (0 for the first wait); `waitedMs` is the time spent since the first failure.
 * The last wait is cut so that the total never goes over the bound.
 */
export function nextBusyDelay(policy: JournalRetryPolicy, attempt: number, waitedMs: number): number | null {
  const left = policy.busyWaitMs - waitedMs;
  if (left <= 0) return null;
  return Math.min(policy.backoffMs * 2 ** attempt, policy.capMs, left);
}
