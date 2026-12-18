import { watch as fsWatch } from "node:fs";

import { runGitAsync } from "@agent-harness/plugin-projects";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";
import { TaskFolderPhase } from "@agent-harness/protocol";

import { readRepoStatus, statusChanged, StatusFreshness } from "./TaskFolderStatus";
import type { TaskFolderRepoStatus, TaskFolderStatus } from "./TaskFolderStatus";

/** Why a refresh runs. */
export const RefreshReason = {
  Watcher: "watcher",
  Focus: "focus",
  TurnEnd: "turn_end",
  OwnWrite: "own_write",
  Manual: "manual",
} as const;
export type RefreshReason = (typeof RefreshReason)[keyof typeof RefreshReason];

/** Timers and time, injected so tests use a fake. */
export interface IClock {
  now(): number;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export const systemClock: IClock = {
  now: () => Date.now(),
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Watches a directory and calls `listener` on any change in it. Returns the close function. */
export type DirWatch = (dir: string, listener: () => void) => () => void;

/** The default adapter: `fs.watch` on the directory. A watch error closes quietly; the focus and turn-end refreshes still run. */
export const fsDirWatch: DirWatch = (dir, listener) => {
  try {
    const handle = fsWatch(dir, { persistent: false }, () => listener());
    handle.on("error", () => handle.close());
    return () => handle.close();
  } catch {
    return () => undefined;
  }
};

/** One repo to read and watch. `gitDir` is the git directory (for a linked worktree: its own); `commonDir` holds the branch refs when it differs. */
export interface IWatchedRepo {
  readonly name: string;
  readonly path: string;
  readonly gitDir: string;
  readonly commonDir?: string;
}

export interface IStatusChange {
  readonly status: TaskFolderStatus;
  readonly reason: RefreshReason;
}

export interface ITaskFolderStatusWatcherOptions {
  readonly git?: GitRunnerLike;
  readonly watch?: DirWatch;
  readonly clock?: IClock;
  /** Trailing debounce of watcher bursts (default 750 ms: a git status is costly, so a burst of file events must settle first). */
  readonly debounceMs?: number;
  /** Own-write window (default 500 ms). */
  readonly suppressMs?: number;
}

/** Idle: no read runs. Reading: one read runs, and `rerun` holds the reason of the one more read that must follow it. */
type Refresh =
  | { readonly kind: "idle" }
  | { readonly kind: "reading"; readonly running: Promise<TaskFolderStatus>; rerun: RefreshReason | null };

const IDLE: Refresh = { kind: "idle" };

interface Entry {
  readonly projectId: string;
  readonly name: string;
  repos: readonly IWatchedRepo[];
  phase: TaskFolderPhase;
  closers: (() => void)[];
  debounce: unknown;
  suppressTimer: unknown;
  snapshot: TaskFolderStatus | null;
  refresh: Refresh;
}

const keyOf = (projectId: string, name: string): string => `${projectId}\0${name}`;

/**
 * Keeps one cached status per tracked task folder and tells `onChange` listeners when it differs from the last one.
 * Triggers: a watcher on each repo's git directory (never on HEAD alone: git renames HEAD.lock), and explicit `refresh` calls
 * (focus, turn end, own write, manual). Own writes call `suppress`: the watcher is muted for a short window, then one refresh runs.
 */
export class TaskFolderStatusWatcher {
  private readonly git: GitRunnerLike;
  private readonly watchDir: DirWatch;
  private readonly clock: IClock;
  private readonly debounceMs: number;
  private readonly suppressMs: number;
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<(change: IStatusChange) => void>();
  private disposed = false;

  constructor(options: ITaskFolderStatusWatcherOptions = {}) {
    this.git = options.git ?? runGitAsync;
    this.watchDir = options.watch ?? fsDirWatch;
    this.clock = options.clock ?? systemClock;
    this.debounceMs = options.debounceMs ?? 750;
    this.suppressMs = options.suppressMs ?? 500;
  }

  /** Starts (or restarts) watching a task folder. Does not read: call `refresh` for the first snapshot. */
  track(projectId: string, name: string, repos: readonly IWatchedRepo[], phase: TaskFolderPhase = TaskFolderPhase.Ready): void {
    if (this.disposed) return;
    const key = keyOf(projectId, name);
    const old = this.entries.get(key);
    if (old !== undefined) this.close(old);
    const entry: Entry = { projectId, name, repos, phase, closers: [], debounce: null, suppressTimer: null, snapshot: old?.snapshot ?? null, refresh: IDLE };
    this.entries.set(key, entry);
    const dirs = new Set(repos.flatMap((repo) => [repo.gitDir, ...(repo.commonDir === undefined ? [] : [repo.commonDir])]));
    for (const dir of dirs) entry.closers.push(this.watchDir(dir, () => this.onWatcherEvent(entry)));
  }

  untrack(projectId: string, name: string): void {
    const key = keyOf(projectId, name);
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    this.close(entry);
    this.entries.delete(key);
  }

  /** The last status, or `null` when never read. */
  snapshot(projectId: string, name: string): TaskFolderStatus | null {
    return this.entries.get(keyOf(projectId, name))?.snapshot ?? null;
  }

  onChange(callback: (change: IStatusChange) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  /** Mutes the watcher for the own-write window. When the window ends, one refresh runs. Calling again extends the window. */
  suppress(projectId: string, name: string): void {
    const entry = this.entries.get(keyOf(projectId, name));
    if (entry === undefined || this.disposed) return;
    this.clearTimer(entry, "debounce");
    this.clearTimer(entry, "suppressTimer");
    entry.suppressTimer = this.clock.setTimer(() => {
      entry.suppressTimer = null;
      this.refreshQuietly(projectId, name, RefreshReason.OwnWrite);
    }, this.suppressMs);
  }

  /** Reads the folder now and publishes when it changed. Calls that overlap a running read share one follow-up read. Returns the new snapshot. */
  async refresh(projectId: string, name: string, reason: RefreshReason): Promise<TaskFolderStatus | null> {
    const entry = this.entries.get(keyOf(projectId, name));
    if (entry === undefined || this.disposed) return null;
    if (entry.refresh.kind === "reading") {
      entry.refresh.rerun = reason;
      await entry.refresh.running;
      return entry.snapshot;
    }
    return this.run(entry, reason);
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.entries.values()) this.close(entry);
    this.entries.clear();
    this.listeners.clear();
  }

  /** A refresh nobody awaits: a folder removed under it makes the git read fail, and that is not an error to raise. */
  private refreshQuietly(projectId: string, name: string, reason: RefreshReason): void {
    this.refresh(projectId, name, reason).catch(() => undefined);
  }

  private runQuietly(entry: Entry, reason: RefreshReason): void {
    this.run(entry, reason).catch(() => undefined);
  }

  private async run(entry: Entry, reason: RefreshReason): Promise<TaskFolderStatus> {
    const running = this.read(entry, reason);
    const reading: Refresh = { kind: "reading", running, rerun: null };
    entry.refresh = reading;
    try {
      return await running;
    } finally {
      entry.refresh = IDLE;
      const again = reading.rerun;
      if (again !== null && !this.disposed && this.entries.get(keyOf(entry.projectId, entry.name)) === entry) this.runQuietly(entry, again);
    }
  }

  private async read(entry: Entry, reason: RefreshReason): Promise<TaskFolderStatus> {
    const sleep = (ms: number): Promise<void> => new Promise((done) => this.clock.setTimer(done, ms));
    const previous = entry.snapshot;
    let freshness: StatusFreshness = StatusFreshness.Live;
    // the repos of one folder are read together; the git limiter keeps the process count down
    const reads = await Promise.all(entry.repos.map((repo) => {
      const cached = previous?.repos.find((known) => known.repo === repo.path);
      return readRepoStatus(repo.path, this.git, { sleep, ...(cached === undefined ? {} : { cached }) });
    }));
    const repos: TaskFolderRepoStatus[] = reads.map((read) => read.status);
    if (reads.some((read) => read.freshness === StatusFreshness.Cached)) freshness = StatusFreshness.Cached;
    const next: TaskFolderStatus = { projectId: entry.projectId, name: entry.name, phase: entry.phase, repos, freshness };
    const changed = statusChanged(previous, next);
    entry.snapshot = next;
    if (changed && !this.disposed) for (const listener of [...this.listeners]) listener({ status: next, reason });
    return next;
  }

  private onWatcherEvent(entry: Entry): void {
    if (this.disposed || entry.suppressTimer !== null) return;
    this.clearTimer(entry, "debounce");
    entry.debounce = this.clock.setTimer(() => {
      entry.debounce = null;
      this.refreshQuietly(entry.projectId, entry.name, RefreshReason.Watcher);
    }, this.debounceMs);
  }

  private clearTimer(entry: Entry, which: "debounce" | "suppressTimer"): void {
    if (entry[which] === null) return;
    this.clock.clearTimer(entry[which]);
    entry[which] = null;
  }

  private close(entry: Entry): void {
    this.clearTimer(entry, "debounce");
    this.clearTimer(entry, "suppressTimer");
    for (const close of entry.closers.splice(0)) close();
  }
}
