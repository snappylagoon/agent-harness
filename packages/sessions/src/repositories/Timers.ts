import type { Timer, TimerState } from "@agent-harness/core";

export interface ITimerRepository {
  add(timer: Timer): Promise<void>;

  get(tenant: string, id: string): Promise<Timer | null>;

  list(tenant: string, filter?: { readonly sessionId?: string; readonly state?: TimerState }): Promise<readonly Timer[]>;

  /** Timers of the session that still count toward its limit: `active` or `paused`. */
  countOpen(tenant: string, sessionId: string): Promise<number>;

  /** Active timers whose next time has come, oldest first. */
  due(now: Date, limit: number): Promise<readonly Timer[]>;

  /**
   * Writes `next` only if the stored row is still in the `expected` state with the `expected` next time. False means another writer moved it first: that writer owns
   * the firing, so this one starts no wake.
   */
  move(next: Timer, expected: { readonly state: TimerState; readonly nextDueAt: Date | null }): Promise<boolean>;
}
