/**
 * The agent's part of background jobs (docs/JOBS_AND_SUBAGENT_SESSIONS.md, "Delivery").
 *
 * `AiTurnJobs` wraps a job host for one turn. A call that starts a job through it is announced (`job.started`). When a job the
 * turn started ends while the turn still runs, it is announced (`job.settled`) and, for the agent's own in-memory host, said to
 * the model: steered into the turn as `jobResultText(job)`, applied before the next model call as a person's `inject` is.
 *
 * A job that ends after the turn did is not delivered here. The app reads it from `onSettled` of the host, and may continue the
 * conversation with `AiAgent.deliverJob`. A host the caller passes (the session layer's) does its own delivery, so for it the
 * wrapper only announces.
 *
 * Jobs are background work: the turn never waits for one, and cancelling the turn does not cancel them.
 */

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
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

  private readonly unsubscribe: () => void;

  private ended = false;

  /**
   * `steering` is the turn's inbox, when the agent delivers results itself (its own in-memory host); `null` for a host that
   * delivers on its own.
   */
  constructor(
    private readonly host: IAiJobHost,
    private readonly emit: AiEmitter,
    private readonly steering: AiSteering | null,
  ) {
    this.unsubscribe = host.onSettled(async (job) => {
      await this.settled(job);
    });
    // a turn that ended (or waits for a person) delivers nothing more: its jobs are the app's to hear of
    emit.addSink((event) => {
      if (event.kind === AiAgentEventKind.TurnEnded || event.kind === AiAgentEventKind.TurnSuspended) {
        this.ended = true;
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
    // it may have ended before the host returned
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

  /** The turn is over: no more announcing, no more steering. */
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
      if (!this.steering.submit(aiSteer(AiAgentCommandName.Inject, said, { ref: job.id }))) {
        // the turn's inbox is closed: it ended, and the app hears of the job from `onSettled`
        return;
      }
    }
    // checked again at the emitter's lock: the turn may have ended while this waited, and nothing follows `turn.ended`
    await this.emit.emitWhile(() => !this.ended, AiJobSettledEvent, {
      jobId: job.id,
      tool: job.tool,
      callId: job.callId,
      state: job.state,
    });
  }
}
