import { createHash } from "node:crypto";

import type { IClock } from "../taskfolders";

/** Timing of the forge watcher (plan 4.4), in milliseconds. */
export const FORGE_WATCH = {
  /** A check is queued or in progress. */
  running: 15_000,
  /** The pull request is open and its checks are done. */
  open: 60_000,
  /** The pull request is merged or closed. */
  closed: 15 * 60_000,
  /** Largest delay after consecutive failures. */
  failureCap: 15 * 60_000,
  /** The last client left: the watch stops after this delay. */
  stopDelay: 30_000,
  /** A client id that is not renewed within this time is dropped. */
  lease: 600_000,
  /** Reads that run at once across all watches. */
  maxConcurrent: 3,
  /** Jitter of each delay, as a fraction (plus or minus). */
  jitter: 0.1,
} as const;

/** Lifecycle of one watch. */
export const ForgeWatchState = {
  /** Created, no read queued yet. */
  Idle: "idle",
  /** A timer or the read queue holds the next read. */
  Scheduled: "scheduled",
  /** A read is in flight. */
  Reading: "reading",
  /** The last read failed: the next read waits the backed-off delay. */
  Backoff: "backoff",
  /** The last client left: the watch stops when the stop timer fires. */
  Stopping: "stopping",
} as const;
export type ForgeWatchStateName = (typeof ForgeWatchState)[keyof typeof ForgeWatchState];

export type ForgePrPhase = "open" | "merged" | "closed" | (string & {});

export interface IForgeWatchKey {
  readonly provider: string;
  readonly repo: string;
  readonly number: number;
}

export interface IForgeWatchRead {
  /** The normalized value (pull request, checks, threads): it is hashed to detect a change. */
  readonly value: unknown;
  /** At least one check is queued or in progress. */
  readonly checksPending: boolean;
  readonly state: ForgePrPhase;
}

export interface IForgeWatchChange extends IForgeWatchKey {
  readonly revision: number;
}

export interface IForgeWatcherDeps {
  readonly clock: IClock;
  read(key: IForgeWatchKey, signal: AbortSignal): Promise<IForgeWatchRead>;
  publish(change: IForgeWatchChange): void;
  readonly random?: () => number;
  readonly maxConcurrent?: number;
}

/** The delay to the next read of a healthy watch, from what the last read saw. */
export function forgeCadence(read: Pick<IForgeWatchRead, "checksPending" | "state">): number {
  if (read.state === "merged" || read.state === "closed") return FORGE_WATCH.closed;
  return read.checksPending ? FORGE_WATCH.running : FORGE_WATCH.open;
}

/** The delay after `failures` consecutive failures: the base cadence doubled per failure, capped. */
export function forgeBackoff(base: number, failures: number): number {
  return Math.min(base * 2 ** failures, FORGE_WATCH.failureCap);
}

export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v === null || typeof v !== "object" || Array.isArray(v)) return v;
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) sorted[k] = (v as Record<string, unknown>)[k];
    return sorted;
  });
}

export function forgeHash(value: unknown): string {
  return createHash("sha256").update(stableJson(value) ?? "null").digest("hex");
}

interface IWatchSeen {
  hash: string | null;
  lastReadAt: number | null;
}

interface IWatch {
  readonly id: string;
  readonly key: IForgeWatchKey;
  readonly clients: Map<string, unknown>;
  state: ForgeWatchStateName;
  revision: number;
  /** What the last finished read left behind. */
  seen: IWatchSeen;
  cadence: number;
  failures: number;
  timer: unknown;
  stopTimer: unknown;
  queued: boolean;
  controller: AbortController | null;
}

/**
 * One watcher per host. A watch is (provider, repo, number) held by client ids. It reads on a cadence that
 * follows the pull request, hashes the normalized value, and publishes only a real change with a revision.
 */
export class ForgeWatcher {
  private readonly clock: IClock;
  private readonly random: () => number;
  private readonly maxConcurrent: number;
  private readonly watches = new Map<string, IWatch>();
  private readonly queue: IWatch[] = [];
  private active = 0;
  private disposed = false;

  constructor(private readonly deps: IForgeWatcherDeps) {
    this.clock = deps.clock;
    this.random = deps.random ?? Math.random;
    this.maxConcurrent = deps.maxConcurrent ?? FORGE_WATCH.maxConcurrent;
  }

  /** The current revision (0 before the first read). The same client id again only renews its lease. */
  watch(key: IForgeWatchKey, clientId: string): number {
    if (this.disposed) return 0;
    const id = watchId(key);
    let w = this.watches.get(id);
    if (w === undefined) {
      w = { id, key, clients: new Map(), state: ForgeWatchState.Idle, revision: 0, seen: { hash: null, lastReadAt: null }, cadence: FORGE_WATCH.open, failures: 0, timer: null, stopTimer: null, queued: false, controller: null };
      this.watches.set(id, w);
      this.renew(w, clientId);
      this.enqueue(w);
      return w.revision;
    }
    this.renew(w, clientId);
    if (w.state === ForgeWatchState.Stopping) {
      this.clock.clearTimer(w.stopTimer);
      w.stopTimer = null;
      w.state = ForgeWatchState.Idle;
      this.scheduleNext(w);
    } else if (w.state !== ForgeWatchState.Reading && !w.queued && w.seen.lastReadAt !== null && this.clock.now() - w.seen.lastReadAt > w.cadence) {
      this.enqueue(w);
    }
    return w.revision;
  }

  unwatch(key: IForgeWatchKey, clientId: string): void {
    const w = this.watches.get(watchId(key));
    if (w === undefined) return;
    this.dropClient(w, clientId);
  }

  /** Reads now: the cached data of the watch changed (a write). It does nothing while a read runs or the watch stops. */
  refresh(key: IForgeWatchKey): void {
    const w = this.watches.get(watchId(key));
    if (w === undefined || w.state === ForgeWatchState.Reading || w.state === ForgeWatchState.Stopping) return;
    this.enqueue(w);
  }

  /** The state of a watch, or null when none exists. */
  stateOf(key: IForgeWatchKey): ForgeWatchStateName | null {
    return this.watches.get(watchId(key))?.state ?? null;
  }

  revisionOf(key: IForgeWatchKey): number {
    return this.watches.get(watchId(key))?.revision ?? 0;
  }

  size(): number {
    return this.watches.size;
  }

  dispose(): void {
    this.disposed = true;
    for (const w of [...this.watches.values()]) this.remove(w);
    this.queue.length = 0;
  }

  private renew(w: IWatch, clientId: string): void {
    const old = w.clients.get(clientId);
    if (old !== undefined) this.clock.clearTimer(old);
    w.clients.set(clientId, this.clock.setTimer(() => this.dropClient(w, clientId), FORGE_WATCH.lease));
  }

  private dropClient(w: IWatch, clientId: string): void {
    const timer = w.clients.get(clientId);
    if (timer === undefined) return;
    this.clock.clearTimer(timer);
    w.clients.delete(clientId);
    if (w.clients.size > 0 || w.state === ForgeWatchState.Stopping) return;
    this.clock.clearTimer(w.timer);
    w.timer = null;
    w.state = ForgeWatchState.Stopping;
    w.stopTimer = this.clock.setTimer(() => this.remove(w), FORGE_WATCH.stopDelay);
  }

  private remove(w: IWatch): void {
    this.clock.clearTimer(w.timer);
    this.clock.clearTimer(w.stopTimer);
    for (const timer of w.clients.values()) this.clock.clearTimer(timer);
    w.clients.clear();
    w.timer = null;
    w.stopTimer = null;
    w.controller?.abort();
    w.controller = null;
    w.queued = false;
    const at = this.queue.indexOf(w);
    if (at >= 0) this.queue.splice(at, 1);
    if (this.watches.get(w.id) === w) this.watches.delete(w.id);
  }

  private enqueue(w: IWatch): void {
    if (w.queued) return;
    this.clock.clearTimer(w.timer);
    w.timer = null;
    w.queued = true;
    w.state = ForgeWatchState.Scheduled;
    this.queue.push(w);
    this.pump();
  }

  private pump(): void {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const w = this.queue.shift() as IWatch;
      w.queued = false;
      if (this.watches.get(w.id) !== w) continue;
      this.active++;
      void this.run(w).finally(() => {
        this.active--;
        this.pump();
      });
    }
  }

  private async run(w: IWatch): Promise<void> {
    const controller = new AbortController();
    w.controller = controller;
    w.state = ForgeWatchState.Reading;
    try {
      const read = await this.deps.read(w.key, controller.signal);
      if (controller.signal.aborted) return;
      w.failures = 0;
      w.cadence = forgeCadence(read);
      const hash = forgeHash(read.value);
      if (w.seen.hash === null) {
        w.revision = 1;
      } else if (hash !== w.seen.hash) {
        w.revision++;
        this.deps.publish({ ...w.key, revision: w.revision });
      }
      w.seen.hash = hash;
    } catch {
      if (controller.signal.aborted) return;
      w.failures++;
    }
    w.seen.lastReadAt = this.clock.now();
    w.controller = null;
    if (this.watches.get(w.id) === w && w.state === ForgeWatchState.Reading) this.scheduleNext(w);
  }

  private scheduleNext(w: IWatch): void {
    const failed = w.failures > 0;
    const base = failed ? forgeBackoff(w.cadence, w.failures) : w.cadence;
    const age = w.seen.lastReadAt === null ? 0 : this.clock.now() - w.seen.lastReadAt;
    const delay = Math.max(0, Math.round(base * (1 + (this.random() * 2 - 1) * FORGE_WATCH.jitter)) - age);
    w.state = failed ? ForgeWatchState.Backoff : ForgeWatchState.Scheduled;
    this.clock.clearTimer(w.timer);
    w.timer = this.clock.setTimer(() => {
      w.timer = null;
      this.enqueue(w);
    }, delay);
  }
}

export function watchId(key: IForgeWatchKey): string {
  return `${key.provider}\u0000${key.repo}\u0000${key.number}`;
}
