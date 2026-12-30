import { linkedSignal } from "@agent-harness/core/LinkedSignal";

export type CleanupStop = "cancelled" | "budget" | "busy" | null;
export type CleanupOptions = { signal?: AbortSignal; budgetMs?: number; lifetime?: AbortSignal };
type CleanupStep = <T>(work: () => Promise<T>) => Promise<T>;
const FlightPhase = { Running: "running", Draining: "draining" } as const;
type Flight = { phase: (typeof FlightPhase)[keyof typeof FlightPhase]; pending: Set<Promise<unknown>>; settled: Promise<void>; complete: () => void };
const flights = new WeakMap<object, Flight>();
const flightStops = new WeakMap<object, AbortController>();
const OwnerPhase = { Closing: "closing", Closed: "closed" } as const;
const owners = new WeakMap<object, { phase: (typeof OwnerPhase)[keyof typeof OwnerPhase] }>();
const admittedDeletions = new WeakMap<object, Set<Promise<unknown>>>();

/** Own actual source I/O through its final publication, including timed-out puts. */
export function beginSessionCleanupActivity(host: object): () => void {
  if (owners.has(host)) throw new Error("session cleanup admission is closed");
  let admitted = admittedDeletions.get(host);
  if (admitted === undefined) { admitted = new Set(); admittedDeletions.set(host, admitted); }
  let complete!: () => void;
  const actual = new Promise<void>(resolve => { complete = resolve; });
  admitted.add(actual);
  const owner = admitted;
  return () => { owner.delete(actual); complete(); };
}

/** Admission and registration are synchronous, before any deletion unit opens. */
export function withSessionDeletionAdmission<T>(host: object, work: () => Promise<T>): Promise<T> {
  if (owners.has(host)) return Promise.reject(new Error("session deletion admission is closed"));
  let admitted = admittedDeletions.get(host);
  if (admitted === undefined) { admitted = new Set(); admittedDeletions.set(host, admitted); }
  const actual = Promise.resolve().then(work);
  admitted.add(actual);
  const owner = admitted;
  const settled = () => owner.delete(actual);
  void actual.then(settled, settled);
  return actual;
}

export function beginSessionCleanupShutdown(host: object): void {
  if (owners.has(host)) return;
  owners.set(host, { phase: OwnerPhase.Closing });
  const queue = queues.get(host);
  if (queue?.drain.phase === DrainPhase.Scheduled) {
    clearTimeout(queue.drain.timer);
    queue.drain = { phase: DrainPhase.Idle };
  }
  const reason = new Error("session cleanup owner is closing");
  flightStops.get(host)?.abort(reason);
}

export class SessionCleanupShutdownPending extends Error {
  constructor(readonly pending: number, readonly queued: number) {
    super("session cleanup shutdown pending: " + pending + " admitted operation(s), " + queued + " retained effect(s); dependencies remain mounted");
    this.name = "SessionCleanupShutdownPending";
  }
}

/** A bounded refusal is never permission to dispose dependencies beneath I/O. */
export async function awaitSessionCleanupShutdown(host: object, budgetMs = 2000): Promise<void> {
  beginSessionCleanupShutdown(host);
  const flight = flights.get(host);
  const admitted = [...(admittedDeletions.get(host) ?? [])];
  const waits: Promise<unknown>[] = [...admitted, ...(flight === undefined ? [] : [flight.settled])];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const settled = await Promise.race([
      Promise.allSettled(waits).then(() => true),
      new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), Math.max(1, Math.min(2000, budgetMs))); }),
    ]);
    if (!settled) throw new SessionCleanupShutdownPending((admittedDeletions.get(host)?.size ?? 0) + (flights.get(host)?.pending.size ?? 0), queues.get(host)?.jobs.size ?? 0);
    const owner = owners.get(host);
    if (owner !== undefined) owner.phase = OwnerPhase.Closed;
  } finally { if (timer !== undefined) clearTimeout(timer); }
}

/** A caller deadline cannot admit more work while the actual operation is draining. */
export async function withSessionCleanupBudget(host: object, options: CleanupOptions, run: (step: CleanupStep, signal: AbortSignal) => Promise<void>): Promise<CleanupStop> {
  if (owners.has(host) || options.signal?.aborted || options.lifetime?.aborted) return "cancelled";
  if (flights.has(host)) return "busy";
  let complete!: () => void;
  const settled = new Promise<void>(resolve => { complete = resolve; });
  const flight: Flight = { phase: FlightPhase.Running, pending: new Set(), settled, complete };
  flights.set(host, flight);
  const release = () => {
    if (flight.phase === FlightPhase.Draining && flight.pending.size === 0 && flights.get(host) === flight) { flights.delete(host); flight.complete(); wakePostCommitQueue(host); }
  };
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error("session cleanup work budget exhausted")), Math.max(1, Math.min(2000, options.budgetMs ?? 2000)));
  const ownerStop = new AbortController();
  flightStops.set(host, ownerStop);
  const link = linkedSignal(options.signal, options.lifetime, ownerStop.signal, deadline.signal);
  let interrupt!: () => void;
  const interrupted = new Promise<never>((_resolve, reject) => {
    interrupt = () => reject(link.signal.reason);
    link.signal.addEventListener("abort", interrupt, { once: true });
  });
  const step: CleanupStep = work => {
    link.signal.throwIfAborted();
    const actual = Promise.resolve().then(work);
    flight.pending.add(actual);
    const settled = () => { flight.pending.delete(actual); release(); };
    void actual.then(settled, settled);
    return Promise.race([actual, interrupted]);
  };
  try { await run(step, link.signal); return null; }
  catch (error) {
    if (!link.signal.aborted) throw error;
    return owners.has(host) || options.signal?.aborted || options.lifetime?.aborted ? "cancelled" : "budget";
  } finally {
    clearTimeout(timer);
    flightStops.delete(host);
    link.signal.removeEventListener("abort", interrupt);
    link.dispose();
    flight.phase = FlightPhase.Draining;
    release();
  }
}

export type SessionDeletionEffect = {
  action: string;
  sessionId: string;
  work: () => unknown | Promise<unknown>;
  priority?: number;
  /** Synchronous handoff to an existing durable owner, such as the file collector. */
  durable?: { handoff: () => void };
};
const JobPhase = { Pending: "pending", Running: "running", Retry: "retry" } as const;
type Job = { effect: SessionDeletionEffect; attempts: number; state:
  | { phase: typeof JobPhase.Pending }
  | { phase: typeof JobPhase.Running }
  | { phase: typeof JobPhase.Retry; dueAt: number; error: unknown }
};
const DrainPhase = { Idle: "idle", Scheduled: "scheduled", Running: "running" } as const;
type PostQueue = { jobs: Map<string, Job>; lifetime?: AbortSignal; drain:
  | { phase: typeof DrainPhase.Idle }
  | { phase: typeof DrainPhase.Scheduled; timer: ReturnType<typeof setTimeout> }
  | { phase: typeof DrainPhase.Running; work: Promise<PostCommitCleanupReport> }
};
const queues = new WeakMap<object, PostQueue>();
export type PostCommitCleanupReport = { attempted: number; failed: number; skipped: number; queued: number; stopped: CleanupStop };

function queueOf(host: object, lifetime?: AbortSignal): PostQueue {
  let queue = queues.get(host);
  if (queue === undefined) {
    queue = { jobs: new Map(), drain: { phase: DrainPhase.Idle } };
    queues.set(host, queue);
  }
  if (queue.lifetime === undefined && lifetime !== undefined) {
    queue.lifetime = lifetime;
    const owner = queue;
    lifetime.addEventListener("abort", () => {
      if (owner.drain.phase === DrainPhase.Scheduled) {
        clearTimeout(owner.drain.timer);
        owner.drain = { phase: DrainPhase.Idle };
      }
    }, { once: true });
  }
  return queue;
}

function handoffDurable(queue: PostQueue): void {
  for (const [key, job] of queue.jobs) {
    if (job.state.phase === JobPhase.Running || job.effect.durable === undefined) continue;
    try { job.effect.durable.handoff(); queue.jobs.delete(key); }
    catch (error) { job.state = { phase: JobPhase.Retry, dueAt: Date.now() + 1000, error }; }
  }
}

function wakePostCommitQueue(host: object): void {
  const queue = queues.get(host);
  if (owners.has(host) || queue === undefined || queue.lifetime?.aborted || queue.drain.phase !== DrainPhase.Idle || flights.has(host)) return;
  handoffDurable(queue);
  const pending = [...queue.jobs.values()].filter(job => job.state.phase !== JobPhase.Running);
  if (pending.length === 0) return;
  const dueAt = Math.min(...pending.map(job => job.state.phase === JobPhase.Retry ? job.state.dueAt : Date.now()));
  const timer = setTimeout(() => {
    queue.drain = { phase: DrainPhase.Idle };
    void drainPostCommitQueue(host, queue, { lifetime: queue.lifetime }).catch(error => console.warn("session cleanup queue drain failed", error));
  }, Math.max(0, dueAt - Date.now()));
  (timer as { unref?: () => void }).unref?.();
  queue.drain = { phase: DrainPhase.Scheduled, timer };
}

async function drainPostCommitQueue(host: object, queue: PostQueue, options: CleanupOptions): Promise<PostCommitCleanupReport> {
  const report: PostCommitCleanupReport = { attempted: 0, failed: 0, skipped: 0, queued: queue.jobs.size, stopped: null };
  if (queue.drain.phase === DrainPhase.Running) return { ...report, stopped: "busy" };
  if (queue.drain.phase === DrainPhase.Scheduled) clearTimeout(queue.drain.timer);
  const work = (async () => {
    try {
      report.stopped = await withSessionCleanupBudget(host, options, async (step, signal) => {
        for (let count = 0; count < 64; count += 1) {
          signal.throwIfAborted();
          const next = [...queue.jobs.entries()].filter(([, job]) => job.state.phase === JobPhase.Pending || job.state.phase === JobPhase.Retry && job.state.dueAt <= Date.now())
            .sort(([, a], [, b]) => (a.effect.priority ?? 0) - (b.effect.priority ?? 0))[0];
          if (next === undefined) break;
          const [key, job] = next;
          report.attempted += 1;
          try {
            await step(async () => {
              job.attempts += 1;
              job.state = { phase: JobPhase.Running };
              try { await job.effect.work(); queue.jobs.delete(key); }
              catch (error) {
                job.state = { phase: JobPhase.Retry, error, dueAt: Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(job.attempts - 1, 10)) };
                console.warn(`committed session cleanup retained: ${job.effect.action} (${job.effect.sessionId})`, error);
                throw error;
              }
            });
          } catch (error) { signal.throwIfAborted(); report.failed += 1; }
        }
      });
      return report;
    } finally {
      queue.drain = { phase: DrainPhase.Idle };
      if (!owners.has(host)) handoffDurable(queue);
      report.queued = queue.jobs.size;
      wakePostCommitQueue(host);
    }
  })();
  queue.drain = { phase: DrainPhase.Running, work };
  return work;
}

export function postCommitSessionCleanupStatus(host: object): { queued: number; failures: { sessionId: string; action: string; error: unknown; attempts: number }[] } {
  const queue = queues.get(host);
  return { queued: queue?.jobs.size ?? 0, failures: [...(queue?.jobs.values() ?? [])].flatMap(job => job.state.phase === JobPhase.Retry ? [{ sessionId: job.effect.sessionId, action: job.effect.action, error: job.state.error, attempts: job.attempts }] : []) };
}

export async function runPostCommitSessionCleanup(host: object, effects: readonly SessionDeletionEffect[], options: CleanupOptions = {}): Promise<PostCommitCleanupReport> {
  const queue = queueOf(host, options.lifetime);
  for (const effect of effects) {
    const key = JSON.stringify([effect.sessionId, effect.action]);
    if (!queue.jobs.has(key)) queue.jobs.set(key, { effect, attempts: 0, state: { phase: JobPhase.Pending } });
  }
  // An admitted deletion may commit during shutdown. Retain its effects for
  // reporting, but never start work against closing dependencies.
  if (owners.has(host)) return { attempted: 0, failed: 0, skipped: effects.length, queued: queue.jobs.size, stopped: "cancelled" };
  const report = await drainPostCommitQueue(host, queue, { ...options, lifetime: queue.lifetime });
  if (!owners.has(host)) handoffDurable(queue);
  report.skipped = Math.max(0, effects.length - report.attempted);
  report.queued = queue.jobs.size;
  wakePostCommitQueue(host);
  return report;
}
