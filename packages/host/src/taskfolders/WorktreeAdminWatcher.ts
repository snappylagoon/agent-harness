import { existsSync } from "node:fs";

import { normalizePath, worktreeAdminDirs, worktreeFingerprint } from "@agent-harness/plugin-projects";

import { fsDirWatch, systemClock } from "./TaskFolderStatusWatcher";
import type { DirWatch, IClock } from "./TaskFolderStatusWatcher";

export const WORKTREE_WATCH_DEBOUNCE_MS = 125;

/** The first safety poll comes this long after a touch; each poll with no change doubles the wait. */
export const WORKTREE_POLL_MS = 2_000;

export const WORKTREE_POLL_CAP_MS = 60_000;

export const WORKTREE_PARK_MS = 5 * 60_000;

export interface IWorktreeAdminWatcherOptions {
  readonly onChange: (change: { readonly commonDir: string; readonly projectIds: readonly string[] }) => void;
  readonly watch?: DirWatch;
  readonly clock?: IClock;
  readonly debounceMs?: number;
  readonly pollMs?: number;
  readonly pollCapMs?: number;
  readonly parkMs?: number;
  readonly fingerprint?: (commonDir: string) => string;
}

interface Watched {
  readonly commonDir: string;
  readonly projects: Set<string>;
  fingerprint: string;
  touched: number;
  interval: number;
  nextPollAt: number;
  closers: Map<string, () => void>;
  debounce: unknown;
}

const quietClock: IClock = {
  now: () => Date.now(),
  setTimer: (run, ms) => {
    const handle = setTimeout(run, ms);
    handle.unref?.();
    return handle;
  },
  clearTimer: systemClock.clearTimer,
};

export class WorktreeAdminWatcher {
  private readonly watchDir: DirWatch;
  private readonly clock: IClock;
  private readonly debounceMs: number;
  private readonly pollMs: number;
  private readonly pollCapMs: number;
  private readonly parkMs: number;
  private readonly fingerprintOf: (commonDir: string) => string;
  private readonly watched = new Map<string, Watched>();
  private poll: unknown = null;
  private pollDue = 0;
  private disposed = false;

  constructor(private readonly options: IWorktreeAdminWatcherOptions) {
    this.watchDir = options.watch ?? fsDirWatch;
    this.clock = options.clock ?? quietClock;
    this.debounceMs = options.debounceMs ?? WORKTREE_WATCH_DEBOUNCE_MS;
    this.pollMs = options.pollMs ?? WORKTREE_POLL_MS;
    this.pollCapMs = options.pollCapMs ?? WORKTREE_POLL_CAP_MS;
    this.parkMs = options.parkMs ?? WORKTREE_PARK_MS;
    this.fingerprintOf = options.fingerprint ?? worktreeFingerprint;
  }

  track(projectId: string, commonDir: string): void {
    if (this.disposed) return;
    const key = normalizePath(commonDir);
    let entry = this.watched.get(key);
    if (entry === undefined) {
      entry = { commonDir, projects: new Set(), fingerprint: this.fingerprintOf(commonDir), touched: this.clock.now(), interval: this.pollMs, nextPollAt: 0, closers: new Map(), debounce: null };
      this.watched.set(key, entry);
      this.sync(entry);
    }
    entry.projects.add(projectId);
    entry.touched = this.clock.now();
    entry.interval = this.pollMs;
    entry.nextPollAt = entry.touched + entry.interval;
    this.schedule();
  }

  get size(): number {
    return this.watched.size;
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.watched.values()) this.close(entry);
    this.watched.clear();
    if (this.poll !== null) this.clock.clearTimer(this.poll);
    this.poll = null;
  }

  private sync(entry: Watched): void {
    const wanted = new Set(worktreeAdminDirs(entry.commonDir).filter((dir) => existsSync(dir)));
    for (const [dir, close] of [...entry.closers]) {
      if (!wanted.has(dir)) {
        close();
        entry.closers.delete(dir);
      }
    }
    for (const dir of wanted) {
      if (!entry.closers.has(dir)) entry.closers.set(dir, this.watchDir(dir, () => this.onFileEvent(entry)));
    }
  }

  private onFileEvent(entry: Watched): void {
    if (this.disposed) return;
    if (entry.debounce !== null) this.clock.clearTimer(entry.debounce);
    entry.debounce = this.clock.setTimer(() => {
      entry.debounce = null;
      this.check(entry);
    }, this.debounceMs);
  }

  /** True when the fingerprint changed (and the change was announced). */
  private check(entry: Watched): boolean {
    if (this.disposed) return false;
    this.sync(entry);
    const next = this.fingerprintOf(entry.commonDir);
    if (next === entry.fingerprint) return false;
    entry.fingerprint = next;
    entry.interval = this.pollMs;
    this.options.onChange({ commonDir: entry.commonDir, projectIds: [...entry.projects] });
    return true;
  }

  /** One timer for all repos, set for the earliest due poll. Quiet repos are polled less and less often. */
  private schedule(): void {
    if (this.disposed || this.watched.size === 0) return;
    let due = Infinity;
    for (const entry of this.watched.values()) due = Math.min(due, entry.nextPollAt);
    if (this.poll !== null) {
      if (this.pollDue <= due) return;
      this.clock.clearTimer(this.poll);
    }
    this.pollDue = due;
    this.poll = this.clock.setTimer(() => {
      this.poll = null;
      this.pollDueEntries();
      this.schedule();
    }, Math.max(0, due - this.clock.now()));
  }

  private pollDueEntries(): void {
    const now = this.clock.now();
    for (const [key, entry] of [...this.watched]) {
      if (now - entry.touched > this.parkMs) {
        this.close(entry);
        this.watched.delete(key);
      } else if (entry.nextPollAt <= now) {
        if (!this.check(entry)) entry.interval = Math.min(entry.interval * 2, this.pollCapMs);
        entry.nextPollAt = now + entry.interval;
      }
    }
  }

  private close(entry: Watched): void {
    if (entry.debounce !== null) this.clock.clearTimer(entry.debounce);
    entry.debounce = null;
    for (const close of entry.closers.values()) close();
    entry.closers.clear();
  }
}
