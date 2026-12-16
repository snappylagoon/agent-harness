import { existsSync } from "node:fs";

import { normalizePath, worktreeAdminDirs, worktreeFingerprint } from "@agent-harness/plugin-projects";

import { fsDirWatch, systemClock } from "./TaskFolderStatusWatcher";
import type { DirWatch, IClock } from "./TaskFolderStatusWatcher";

/** The quiet time that joins a burst of file events (one `git worktree add` writes many files) into one check, in ms. */
export const WORKTREE_WATCH_DEBOUNCE_MS = 250;

/** The pause between two shallow checks, in ms. The check reads a few small files; it catches what a file event cannot (a folder deleted by hand). */
export const WORKTREE_POLL_MS = 2_000;

/** A repository nobody asked about for this long is not watched any more, in ms. The poll stops when no repository is left. */
export const WORKTREE_PARK_MS = 5 * 60_000;

export interface IWorktreeAdminWatcherOptions {
  /** Called once per detected change with the projects that asked about the repository. */
  readonly onChange: (change: { readonly commonDir: string; readonly projectIds: readonly string[] }) => void;
  readonly watch?: DirWatch;
  readonly clock?: IClock;
  readonly debounceMs?: number;
  readonly pollMs?: number;
  readonly parkMs?: number;
  readonly fingerprint?: (commonDir: string) => string;
}

interface Watched {
  readonly commonDir: string;
  readonly projects: Set<string>;
  fingerprint: string;
  touched: number;
  closers: Map<string, () => void>;
  debounce: unknown;
}

/** Timers that never keep the process alive. */
const quietClock: IClock = {
  now: () => Date.now(),
  setTimer: (run, ms) => {
    const handle = setTimeout(run, ms);
    handle.unref?.();
    return handle;
  },
  clearTimer: systemClock.clearTimer,
};

/**
 * Tells when the worktree list of a repository changed outside the app. It watches the git admin folders (the common dir, its `worktrees`
 * folder and each entry) with a debounce, and checks a fingerprint of those files every few seconds as well. A change means a different
 * fingerprint, so a burst of events or a file event with no real change announces nothing. The first look of a repository sets the baseline.
 * Nothing runs when no repository was asked about lately.
 */
export class WorktreeAdminWatcher {
  private readonly watchDir: DirWatch;
  private readonly clock: IClock;
  private readonly debounceMs: number;
  private readonly pollMs: number;
  private readonly parkMs: number;
  private readonly fingerprintOf: (commonDir: string) => string;
  private readonly watched = new Map<string, Watched>();
  private poll: unknown = null;
  private disposed = false;

  constructor(private readonly options: IWorktreeAdminWatcherOptions) {
    this.watchDir = options.watch ?? fsDirWatch;
    this.clock = options.clock ?? quietClock;
    this.debounceMs = options.debounceMs ?? WORKTREE_WATCH_DEBOUNCE_MS;
    this.pollMs = options.pollMs ?? WORKTREE_POLL_MS;
    this.parkMs = options.parkMs ?? WORKTREE_PARK_MS;
    this.fingerprintOf = options.fingerprint ?? worktreeFingerprint;
  }

  /** `projectId` looks at the repository with this git common dir: watch it (once) and keep it watched. */
  track(projectId: string, commonDir: string): void {
    if (this.disposed) return;
    const key = normalizePath(commonDir);
    let entry = this.watched.get(key);
    if (entry === undefined) {
      entry = { commonDir, projects: new Set(), fingerprint: this.fingerprintOf(commonDir), touched: this.clock.now(), closers: new Map(), debounce: null };
      this.watched.set(key, entry);
      this.sync(entry);
    }
    entry.projects.add(projectId);
    entry.touched = this.clock.now();
    this.schedule();
  }

  /** The number of repositories that are watched. */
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

  /** Opens the watches that are missing and closes those whose folder is gone. A folder that does not exist yet is picked up at the next sync. */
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

  private check(entry: Watched): void {
    if (this.disposed) return;
    this.sync(entry);
    const next = this.fingerprintOf(entry.commonDir);
    if (next === entry.fingerprint) return;
    entry.fingerprint = next;
    this.options.onChange({ commonDir: entry.commonDir, projectIds: [...entry.projects] });
  }

  private schedule(): void {
    if (this.poll !== null || this.disposed || this.watched.size === 0) return;
    this.poll = this.clock.setTimer(() => {
      this.poll = null;
      const now = this.clock.now();
      for (const [key, entry] of [...this.watched]) {
        if (now - entry.touched > this.parkMs) {
          this.close(entry);
          this.watched.delete(key);
        } else {
          this.check(entry);
        }
      }
      this.schedule();
    }, this.pollMs);
  }

  private close(entry: Watched): void {
    if (entry.debounce !== null) this.clock.clearTimer(entry.debounce);
    entry.debounce = null;
    for (const close of entry.closers.values()) close();
    entry.closers.clear();
  }
}
