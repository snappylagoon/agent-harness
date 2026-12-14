import { selfEditTerminal, type SelfEditJob } from "@agent-harness/core";
import { EventType, isBusGap, type Bus } from "@agent-harness/event-bus";
import type { ISessionUnitOfWork } from "@agent-harness/sessions";

export type SelfEditObservation = {
  /** S3 invalidation hook. Every operation still checks the canonical attempt/revision. */
  watch(jobId: string, changed: () => void): () => void;
  close(): Promise<void>;
};
/** One subscription to the existing transactional bus, shared by the trigger and bound children. No second emitter or poller. */
export async function observeSelfEditJobs(input: {
  bus: Bus;
  tenant: string;
  deploymentId: string;
  unitOfWork(): Promise<ISessionUnitOfWork>;
  /** Schedules the existing effect owner; it must not block committed-event delivery with a long operation. */
  changed(job: SelfEditJob): void;
  failed(error: unknown): void;
}): Promise<SelfEditObservation> {
  if (!input.tenant.trim() || input.tenant !== input.tenant.trim() || !/^[A-Za-z0-9_.:-]{1,128}$/.test(input.deploymentId)) throw new Error("self_edit_observation_scope_invalid");
  const stop = new AbortController();
  const listeners = new Map<string, Set<() => void>>();
  let closed = false;
  let failure: unknown;
  const notify = (job: SelfEditJob) => {
    if (closed || job.target.deploymentId !== input.deploymentId) return;
    for (const listener of listeners.get(job.jobId) ?? []) listener();
    if (!selfEditTerminal(job.phase)) input.changed(job);
  };
  const scan = async () => {
    let after: string | null = null;
    do {
      let page: readonly SelfEditJob[];
      {
        await using unit = await input.unitOfWork();
        page = await unit.selfEditJobs.page(input.tenant, after, 100);
        await unit.commit();
      }
      for (const job of page) notify(job);
      after = page.length === 100 ? page.at(-1)!.jobId : null;
    } while (after !== null && !closed);
  };
  // Capture before the snapshot; inserts on either side of any page are replayed from this cursor.
  let cursor = await input.bus.head();
  const pump = (async () => {
    for await (const event of input.bus.subscribe([EventType.SelfEditJobChanged], { after: cursor, signal: stop.signal })) {
      if (closed) break;
      if (isBusGap(event)) { await scan(); cursor = Math.max(cursor, event.head); continue; }
      if (event.seq <= cursor) continue;
      cursor = event.seq;
      if (!event.subject || event.data.job_id !== event.subject) continue;
      let job: SelfEditJob | null;
      {
        await using unit = await input.unitOfWork();
        job = await unit.selfEditJobs.get(input.tenant, event.subject);
        await unit.commit();
      }
      if (job && event.data.session_id === job.sessionId) notify(job);
    }
    if (!closed) throw new Error("self_edit_observation_ended");
  })();
  const observed = pump.catch(error => {
    if (!closed) {
      closed = true; failure = error; stop.abort();
      for (const callbacks of listeners.values()) for (const listener of callbacks) listener();
      listeners.clear(); input.failed(error);
    }
  });
  try { await scan(); if (failure) throw failure; }
  catch (error) { closed = true; stop.abort(); await observed; throw error; }
  return {
    watch(jobId, changed) {
      if (closed) throw new Error("self_edit_observation_closed");
      let held = listeners.get(jobId);
      if (!held) { held = new Set(); listeners.set(jobId, held); }
      held.add(changed);
      return () => { held!.delete(changed); if (!held!.size) listeners.delete(jobId); };
    },
    async close() { closed = true; stop.abort(); listeners.clear(); await observed; },
  };
}
