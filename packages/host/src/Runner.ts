import type { HostLoop } from "@agent-harness/core";
import type { AuthAuditEvent } from "@agent-harness/plugin-auth";

export type HostEvent =
  | { readonly kind: "audit"; readonly event: AuthAuditEvent }
  | { readonly kind: "ran"; readonly loop: HostLoop; readonly result: unknown }
  | { readonly kind: "failed"; readonly loop: HostLoop; readonly error: unknown }
  | { readonly kind: "note_skipped"; readonly name: string; readonly error: unknown };

export type RunnerJob = {
  readonly name: HostLoop;
  readonly everySeconds: number;
  readonly tick: () => Promise<unknown>;
  /** Says a tick found nothing to do. While ticks are idle the wait doubles from everySeconds up to idleMaxSeconds. */
  readonly isIdle?: (result: unknown) => boolean;
  readonly idleMaxSeconds?: number;
  /** A nudge never starts a tick sooner than this after the last tick started; nudges inside the window make one tick at its end. */
  readonly minNudgeSeconds?: number;
};

type LoopState = {
  intervalSeconds: number;
  pending: boolean;
  forced: boolean;
  lastStartedAt: number;
  wake: ((force: boolean) => void) | null;
};

export class Runner {
  private stopped = false;

  private readonly states = new Map<HostLoop, LoopState>();

  private readonly loops: Promise<void>[] = [];

  constructor(private readonly report: (event: HostEvent) => void) {}

  start(job: RunnerJob): void {
    const state: LoopState = { intervalSeconds: job.everySeconds, pending: false, forced: false, lastStartedAt: Number.NEGATIVE_INFINITY, wake: null };
    this.states.set(job.name, state);
    this.loops.push(this.loop(job, state));
  }

  /** Wakes the loop. A nudge while a tick runs is kept and the next tick starts at once. force skips the minNudgeSeconds window. */
  nudge(name: HostLoop, force = false): void {
    const state = this.states.get(name);
    if (state === undefined) {
      return;
    }
    if (state.wake === null) {
      state.pending = true;
      state.forced ||= force;
    } else {
      state.wake(force);
    }
  }

  has(name: HostLoop): boolean {
    return this.states.has(name);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const state of this.states.values()) {
      state.wake?.(true);
    }
    await Promise.all(this.loops.splice(0));
  }

  private async loop(job: RunnerJob, state: LoopState): Promise<void> {
    while (!this.stopped) {
      await this.wait(job, state);
      if (this.stopped) {
        break;
      }
      state.lastStartedAt = Date.now();
      try {
        const result = await job.tick();
        this.report({ kind: "ran", loop: job.name, result });
        state.intervalSeconds = this.nextInterval(job, state, result);
      } catch (error) {
        state.intervalSeconds = job.everySeconds;
        this.report({ kind: "failed", loop: job.name, error });
      }
    }
    this.states.delete(job.name);
  }

  private nextInterval(job: RunnerJob, state: LoopState, result: unknown): number {
    if (job.isIdle === undefined || !job.isIdle(result)) {
      return job.everySeconds;
    }
    return Math.min(state.intervalSeconds * 2, Math.max(job.idleMaxSeconds ?? job.everySeconds, job.everySeconds));
  }

  private wait(job: RunnerJob, state: LoopState): Promise<void> {
    return new Promise<void>((done) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let coalescing = false;
      const finish = (): void => {
        clearTimeout(timer);
        state.wake = null;
        done();
      };
      const arm = (ms: number): void => {
        clearTimeout(timer);
        timer = setTimeout(finish, ms);
      };
      const wake = (force: boolean): void => {
        if (this.stopped) {
          finish();
          return;
        }
        state.intervalSeconds = job.everySeconds;
        const remaining = force ? 0 : state.lastStartedAt + (job.minNudgeSeconds ?? 0) * 1000 - Date.now();
        if (remaining <= 0) {
          finish();
        } else if (!coalescing) {
          coalescing = true;
          arm(remaining);
        }
      };
      state.wake = wake;
      arm(state.intervalSeconds * 1000);
      if (state.pending) {
        state.pending = false;
        const force = state.forced;
        state.forced = false;
        wake(force);
      }
    });
  }
}
