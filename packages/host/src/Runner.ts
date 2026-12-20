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
};

export class Runner {
  private stopped = false;

  private readonly wakers = new Map<HostLoop, () => void>();

  private readonly loops: Promise<void>[] = [];

  constructor(private readonly report: (event: HostEvent) => void) {}

  start(job: RunnerJob): void {
    this.loops.push(this.loop(job));
  }

  nudge(name: HostLoop): void {
    this.wakers.get(name)?.();
  }

  has(name: HostLoop): boolean {
    return this.wakers.has(name);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const wake of this.wakers.values()) {
      wake();
    }
    await Promise.all(this.loops.splice(0));
  }

  private async loop(job: RunnerJob): Promise<void> {
    while (!this.stopped) {
      await this.wait(job);
      if (this.stopped) {
        break;
      }
      try {
        this.report({ kind: "ran", loop: job.name, result: await job.tick() });
      } catch (error) {
        this.report({ kind: "failed", loop: job.name, error });
      }
    }
    this.wakers.delete(job.name);
  }

  private wait(job: RunnerJob): Promise<void> {
    return new Promise<void>((done) => {
      const timer = setTimeout(finish, job.everySeconds * 1000);
      function finish(): void {
        clearTimeout(timer);
        done();
      }
      this.wakers.set(job.name, finish);
    });
  }
}
