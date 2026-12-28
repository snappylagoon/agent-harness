
import { randomBytes } from "node:crypto";

import { shown } from "@agent-harness/core/Authoring";

import { AiJobState, DEFAULT_JOB_SECONDS, aiJobStateTerminal } from "./Jobs";
import type { AiJobRecord, AiJobStart, IAiJobHost } from "./Jobs";

export const JOB_OUTPUT_LIMIT = 20_000;

export function jobTextCapped(text: string, limit: number = JOB_OUTPUT_LIMIT): string {
  return shown(text, limit);
}

type Entry = {
  record: AiJobRecord;
  readonly abort: AbortController;
  timer: ReturnType<typeof setTimeout> | null;
  cancelReason: string | null;
};

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class AiJobs implements IAiJobHost {
  private readonly entries = new Map<string, Entry>();

  private readonly listeners = new Set<(job: AiJobRecord) => void | Promise<void>>();

  async start(job: AiJobStart): Promise<AiJobRecord> {
    const id = `j_${randomBytes(6).toString("hex")}`;
    const entry: Entry = {
      record: {
        id,
        tool: job.tool,
        callId: job.callId,
        caller: job.caller,
        state: AiJobState.Running,
        startedAt: new Date(),
        finishedAt: null,
        output: null,
        error: null,
        childSessionId: job.childSessionId ?? null,
      },
      abort: new AbortController(),
      timer: null,
      cancelReason: null,
    };
    this.entries.set(id, entry);
    const started = entry.record;
    const seconds = job.timeoutSeconds === undefined ? DEFAULT_JOB_SECONDS : job.timeoutSeconds;
    entry.timer = typeof seconds === "number" && seconds > 0 ? setTimeout(() => {
      void this.finish(entry, AiJobState.Canceled, { error: "time limit" });
    }, seconds * 1000) : null;
    queueMicrotask(() => {
      void this.work(entry, job);
    });
    return started;
  }

  async get(id: string): Promise<AiJobRecord | null> {
    return this.entries.get(id)?.record ?? null;
  }

  async cancel(id: string, reason = "canceled"): Promise<boolean> {
    const entry = this.entries.get(id);
    if (entry === undefined || aiJobStateTerminal(entry.record.state)) {
      return false;
    }
    entry.cancelReason = reason;
    await this.finish(entry, AiJobState.Canceled, { error: reason });
    return true;
  }

  async running(options?: { readonly subAgents?: boolean }): Promise<number> {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (aiJobStateTerminal(entry.record.state)) {
        continue;
      }
      if (options?.subAgents === true && entry.record.childSessionId === null) {
        continue;
      }
      count += 1;
    }
    return count;
  }

  onSettled(listener: (job: AiJobRecord) => void | Promise<void>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async shutdown(): Promise<void> {
    for (const entry of [...this.entries.values()]) {
      if (!aiJobStateTerminal(entry.record.state)) {
        await this.finish(entry, AiJobState.Canceled, { error: "shut down" });
      }
    }
  }

  private async work(entry: Entry, job: AiJobStart): Promise<void> {
    if (aiJobStateTerminal(entry.record.state)) {
      return;
    }
    try {
      const output = await job.run(entry.abort.signal, { id: entry.record.id });
      await this.finish(entry, AiJobState.Succeeded, { output });
    } catch (error) {
      await this.finish(entry, AiJobState.Failed, { error: describe(error) });
    }
  }

  private async finish(entry: Entry, state: AiJobState, result: { output?: string; error?: string }): Promise<void> {
    if (aiJobStateTerminal(entry.record.state)) {
      return;
    }
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.record = {
      ...entry.record,
      state,
      finishedAt: new Date(),
      output: result.output === undefined ? null : jobTextCapped(result.output),
      error: result.error === undefined ? null : jobTextCapped(result.error),
    };
    if (state === AiJobState.Canceled) {
      entry.abort.abort(new Error(result.error ?? "canceled"));
    }
    const final = entry.record;
    for (const listener of [...this.listeners]) {
      try {
        await listener(final);
      } catch (error) {
        console.error(`a job listener threw on ${final.id}`, error);
      }
    }
  }
}
