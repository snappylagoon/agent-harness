import type { IClock } from "@agent-harness/plugin-sdk";

export const DEFAULT_LOCKOUT = { failures: 10, windowSeconds: 300 } as const;

export type LockoutLimit = { readonly failures: number; readonly windowSeconds: number };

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

  blocked(key: string): boolean {
    return this.recent(key).length >= this.limit.failures;
  }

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
