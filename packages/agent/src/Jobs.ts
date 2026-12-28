
import { AiRole, aiMessageFromText } from "@agent-harness/core/Authoring";
import { aiJobStateTerminal } from "./tools/Jobs";
import type { AiJobRecord, AiJobStart, IAiJobHost } from "./tools/Jobs";
import { jobResultText } from "./tools/Jobs";
import { aiSteer } from "./engine/Steering";
import type { AiSteering } from "./engine/Steering";
import type { AiEmitter } from "./events/Emitter";
import { AiAgentCommandName, AiJobSettledEvent, AiJobStartedEvent } from "./events/Kinds";
import { AiAgentEventKind } from "./events/Kinds";

export class AiTurnJobs implements IAiJobHost {
  private readonly started = new Set<string>();

  private readonly done = new Set<string>();

  private detached = 0;

  private detachedWaiters: (() => void)[] = [];

  private readonly unsubscribe: () => void;

  private ended = false;

  constructor(
    private readonly host: IAiJobHost,
    private readonly emit: AiEmitter,
    private readonly steering: AiSteering | null,
  ) {
    this.unsubscribe = host.onSettled(async (job) => {
      await this.settled(job);
    });
    emit.addSink((event) => {
      if (event.kind === AiAgentEventKind.TurnEnded || event.kind === AiAgentEventKind.TurnSuspended) {
        this.ended = true;
      }
    });
  }

  get hasDetached(): boolean {
    return this.detached > 0;
  }

  waitDone(): Promise<void> {
    if (this.detached === 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.detachedWaiters.push(resolve);
    });
  }

  noteDetached(done: Promise<unknown>): void {
    this.detached += 1;
    void done.finally(() => {
      this.detached -= 1;
      if (this.detached === 0) {
        const waiters = this.detachedWaiters;
        this.detachedWaiters = [];
        waiters.forEach((wake) => wake());
      }
    });
  }

  async start(job: AiJobStart): Promise<AiJobRecord> {
    const record = await this.host.start(job);
    this.started.add(record.id);
    if (!this.ended) {
      await this.emit.emit(AiJobStartedEvent, {
        jobId: record.id,
        tool: record.tool,
        callId: record.callId,
        state: record.state,
      });
    }
    const now = await this.host.get(record.id);
    if (now !== null && aiJobStateTerminal(now.state)) {
      await this.settled(now);
    }
    return record;
  }

  get(id: string): Promise<AiJobRecord | null> {
    return this.host.get(id);
  }

  cancel(id: string, reason?: string): Promise<boolean> {
    return this.host.cancel(id, reason);
  }

  running(options?: { readonly subAgents?: boolean }): Promise<number> {
    return this.host.running(options);
  }

  onSettled(listener: (job: AiJobRecord) => void | Promise<void>): () => void {
    return this.host.onSettled(listener);
  }

  close(): void {
    this.ended = true;
    this.unsubscribe();
  }

  private async settled(job: AiJobRecord): Promise<void> {
    if (!this.started.has(job.id) || this.done.has(job.id)) {
      return;
    }
    this.done.add(job.id);
    if (this.ended) {
      return;
    }
    if (this.steering !== null) {
      const said = aiMessageFromText(AiRole.USER, jobResultText(job));
      if (!this.steering.submit(aiSteer(AiAgentCommandName.Inject, said, { ref: job.id, interrupt: false }))) {
        return;
      }
    }
    await this.emit.emitWhile(() => !this.ended, AiJobSettledEvent, {
      jobId: job.id,
      tool: job.tool,
      callId: job.callId,
      state: job.state,
    });
  }
}
