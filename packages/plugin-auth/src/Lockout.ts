import type { IClock } from "@agent-harness/core";

/** How many failures in how long lock a key out. */
export const DEFAULT_LOCKOUT = { failures: 10, windowSeconds: 300 } as const;

export type LockoutLimit = { readonly failures: number; readonly windowSeconds: number };

/**
 * Failure counting in memory, per key (a source address, a token id), over a sliding window: `failures` in `windowSeconds`
 * lock the key out until the oldest of them ages out. Time comes from the clock seam, so a test moves it by hand. A restart
 * forgets the counts; a second process counts its own.
 */
export class FailureCounter {
  private readonly seen = new Map<string, number[]>();

  constructor(
    private readonly clock: Pick<IClock, "now">,
    private readonly limit: LockoutLimit = DEFAULT_LOCKOUT,
  ) {}

  private recent(key: string): number[] {
    const since = this.clock.now().getTime() - this.limit.windowSeconds * 1000;
    const kept = (this.seen.get(key) ?? []).filter((at) => at > since);
    if (kept.length === 0) {
      this.seen.delete(key);
    } else {
      this.seen.set(key, kept);
    }
    return kept;
  }

  /** Whether the key has used up its failures in the window. */
  blocked(key: string): boolean {
    return this.recent(key).length >= this.limit.failures;
  }

  /** Count a failure now. */
  record(key: string): void {
    const kept = this.recent(key);
    kept.push(this.clock.now().getTime());
    this.seen.set(key, kept);
    if (this.seen.size > 10_000) {
      for (const other of [...this.seen.keys()]) {
        this.recent(other);
      }
    }
  }
}
