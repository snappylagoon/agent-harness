import { watch as fsWatch } from "node:fs";

import { GitPriority, normalizePath, runGitAsync, withPriority } from "@agent-harness/plugin-projects";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";
import { TaskFolderPhase } from "@agent-harness/protocol";

import { readRepoStatus, same, statusChanged, StatusFreshness } from "./TaskFolderStatus";
import type { IRepoRead, TaskFolderRepoStatus, TaskFolderStatus } from "./TaskFolderStatus";

export const RefreshReason = {
  Watcher: "watcher",
  Focus: "focus",
  TurnEnd: "turn_end",
  OwnWrite: "own_write",
  Manual: "manual",
} as const;
export type RefreshReason = (typeof RefreshReason)[keyof typeof RefreshReason];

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

/** The listener gets the changed file name (relative to the watched dir) when the platform reports it. */
export type DirWatch = (dir: string, listener: (file?: string | null) => void) => () => void;

export const fsDirWatch: DirWatch = (dir, listener) => {
  try {
    const handle = fsWatch(dir, { persistent: false }, (_event, file) => listener(file === null || file === undefined ? null : String(file)));
    handle.on("error", () => handle.close());
    return () => handle.close();
  } catch {
    return () => undefined;
  }
};

/** Top-level names in a git dir whose changes never alter a status field. */
const NOISE_TOP = new Set(["objects", "logs", "hooks", "info", "lfs", "worktrees", "modules", "FETCH_HEAD", "ORIG_HEAD", "COMMIT_EDITMSG", "gc.log"]);

/** True when a change to this file can alter the status. An unknown name counts as relevant. */
export function isRelevantGitFile(file: string | null | undefined): boolean {
  if (file === null || file === undefined || file === "") return true;
  const parts = file.replace(/\\/g, "/").split("/");
  const top = parts[0] ?? "";
  if (NOISE_TOP.has(top)) return false;
  return !(parts[parts.length - 1] ?? "").endsWith(".lock");
}

export const WATCH_DEBOUNCE_MS = 125;
export const REFRESH_GAP_BASE_MS = 250;
export const REFRESH_GAP_CAP_MS = 5 * 60_000;
export const REFRESH_BACKOFF_BASE_MS = 1_000;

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
  readonly debounceMs?: number;
  readonly suppressMs?: number;
  /** Smallest gap between two watcher-triggered reads of one repo. */
  readonly gapBaseMs?: number;
  readonly gapCapMs?: number;
  readonly backoffBaseMs?: number;
}

/** Per repo: idle, one read running (with at most one rerun queued), or a watcher refresh waiting for the gap to pass. */
type RepoState =
  | { readonly kind: "idle" }
  | { readonly kind: "reading"; readonly running: Promise<IRepoRead>; rerun: RefreshReason | null }
  | { readonly kind: "waiting"; readonly timer: unknown };

const IDLE: RepoState = { kind: "idle" };

interface DirShare {
  refs: number;
  readonly subscribers: Set<(file?: string | null) => void>;
  readonly close: () => void;
}

interface RepoHistory {
  read: IRepoRead | null;
  lastEndAt: number | null;
}

interface RepoShare {
  readonly key: string;
  readonly repo: IWatchedRepo;
  readonly subscribers: Set<Entry>;
  readonly dirs: string[];
  readonly listener: (file?: string | null) => void;
  state: RepoState;
  debounce: unknown;
  history: RepoHistory;
  lastRunMs: number;
  unchangedStreak: number;
}

interface Entry {
  readonly projectId: string;
  readonly name: string;
  readonly shares: readonly RepoShare[];
  phase: TaskFolderPhase;
  suppressTimer: unknown;
  snapshot: TaskFolderStatus | null;
  visible: boolean;
  /** A watcher event came while hidden: refresh on the next focus. */
  stale: boolean;
}

const keyOf = (projectId: string, name: string): string => `${projectId}\0${name}`;

export class TaskFolderStatusWatcher {
  private readonly git: GitRunnerLike;
  private readonly watchDir: DirWatch;
  private readonly clock: IClock;
  private readonly debounceMs: number;
  private readonly suppressMs: number;
  private readonly gapBaseMs: number;
  private readonly gapCapMs: number;
  private readonly backoffBaseMs: number;
  private readonly entries = new Map<string, Entry>();
  private readonly repoShares = new Map<string, RepoShare>();
  private readonly dirShares = new Map<string, DirShare>();
  private readonly listeners = new Set<(change: IStatusChange) => void>();
  private disposed = false;

  constructor(options: ITaskFolderStatusWatcherOptions = {}) {
    this.git = withPriority(options.git ?? runGitAsync, GitPriority.Background);
    this.watchDir = options.watch ?? fsDirWatch;
    this.clock = options.clock ?? systemClock;
    this.debounceMs = options.debounceMs ?? WATCH_DEBOUNCE_MS;
    this.suppressMs = options.suppressMs ?? 500;
    this.gapBaseMs = options.gapBaseMs ?? REFRESH_GAP_BASE_MS;
    this.gapCapMs = options.gapCapMs ?? REFRESH_GAP_CAP_MS;
    this.backoffBaseMs = options.backoffBaseMs ?? REFRESH_BACKOFF_BASE_MS;
  }

  track(projectId: string, name: string, repos: readonly IWatchedRepo[], phase: TaskFolderPhase = TaskFolderPhase.Ready): void {
    if (this.disposed) return;
    const key = keyOf(projectId, name);
    const old = this.entries.get(key);
    const shares = repos.map((repo) => this.acquire(repo));
    const entry: Entry = { projectId, name, shares, phase, suppressTimer: null, snapshot: old?.snapshot ?? null, visible: old?.visible ?? true, stale: false };
    for (const share of shares) share.subscribers.add(entry);
    if (old !== undefined) this.close(old);
    this.entries.set(key, entry);
  }

  untrack(projectId: string, name: string): void {
    const key = keyOf(projectId, name);
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    this.close(entry);
    this.entries.delete(key);
  }

  snapshot(projectId: string, name: string): TaskFolderStatus | null {
    return this.entries.get(keyOf(projectId, name))?.snapshot ?? null;
  }

  onChange(callback: (change: IStatusChange) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  /** Hidden folders only mark themselves stale on a watcher event; they refresh when shown again. */
  setVisible(projectId: string, name: string, visible: boolean): void {
    const entry = this.entries.get(keyOf(projectId, name));
    if (entry === undefined || this.disposed) return;
    entry.visible = visible;
    if (visible && entry.stale) this.refreshQuietly(projectId, name, RefreshReason.Focus);
  }

  suppress(projectId: string, name: string): void {
    const entry = this.entries.get(keyOf(projectId, name));
    if (entry === undefined || this.disposed) return;
    for (const share of entry.shares) this.clearDebounce(share);
    if (entry.suppressTimer !== null) this.clock.clearTimer(entry.suppressTimer);
    entry.suppressTimer = this.clock.setTimer(() => {
      entry.suppressTimer = null;
      this.refreshQuietly(projectId, name, RefreshReason.OwnWrite);
    }, this.suppressMs);
  }

  async refresh(projectId: string, name: string, reason: RefreshReason): Promise<TaskFolderStatus | null> {
    const entry = this.entries.get(keyOf(projectId, name));
    if (entry === undefined || this.disposed) return null;
    await Promise.all(entry.shares.map((share) => this.fetch(share, reason)));
    if (this.entries.get(keyOf(projectId, name)) !== entry) return entry.snapshot;
    this.recompute(entry, reason, true);
    return entry.snapshot;
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.entries.values()) this.close(entry);
    this.entries.clear();
    for (const share of this.repoShares.values()) this.clearDebounce(share), this.clearWaiting(share);
    this.repoShares.clear();
    this.listeners.clear();
  }

  private refreshQuietly(projectId: string, name: string, reason: RefreshReason): void {
    this.refresh(projectId, name, reason).catch(() => undefined);
  }

  // Shared state: one RepoShare per repo path, one DirShare (one fs.watch) per directory.

  private acquire(repo: IWatchedRepo): RepoShare {
    const key = normalizePath(repo.path);
    let share = this.repoShares.get(key);
    if (share === undefined) {
      const created: RepoShare = { key, repo, subscribers: new Set(), dirs: [], listener: (file) => this.onFileEvent(created, file), state: IDLE, debounce: null, history: { read: null, lastEndAt: null }, lastRunMs: 0, unchangedStreak: 0 };
      share = created;
      this.repoShares.set(key, share);
      const dirs = new Set([repo.gitDir, ...(repo.commonDir === undefined ? [] : [repo.commonDir])]);
      for (const dir of dirs) {
        share.dirs.push(dir);
        this.joinDir(dir, share);
      }
    }
    return share;
  }

  private joinDir(dir: string, share: RepoShare): void {
    const key = normalizePath(dir);
    let dirShare = this.dirShares.get(key);
    if (dirShare === undefined) {
      const subscribers = new Set<(file?: string | null) => void>();
      const close = this.watchDir(dir, (file) => {
        for (const listener of [...subscribers]) listener(file);
      });
      dirShare = { refs: 0, subscribers, close };
      this.dirShares.set(key, dirShare);
    }
    dirShare.refs++;
    dirShare.subscribers.add(share.listener);
  }

  private leaveDirs(share: RepoShare): void {
    const listener = share.listener;
    for (const dir of share.dirs) {
      const key = normalizePath(dir);
      const dirShare = this.dirShares.get(key);
      if (dirShare === undefined) continue;
      dirShare.subscribers.delete(listener);
      if (--dirShare.refs <= 0) {
        dirShare.close();
        this.dirShares.delete(key);
      }
    }
  }

  private close(entry: Entry): void {
    if (entry.suppressTimer !== null) this.clock.clearTimer(entry.suppressTimer);
    entry.suppressTimer = null;
    for (const share of entry.shares) {
      share.subscribers.delete(entry);
      if (share.subscribers.size > 0) continue;
      this.clearDebounce(share);
      this.clearWaiting(share);
      this.leaveDirs(share);
      if (this.repoShares.get(share.key) === share) this.repoShares.delete(share.key);
    }
  }

  // File events and debounce.

  private onFileEvent(share: RepoShare, file: string | null | undefined): void {
    if (this.disposed || !isRelevantGitFile(file)) return;
    const live: Entry[] = [];
    for (const entry of share.subscribers) {
      if (!entry.visible) entry.stale = true;
      else if (entry.suppressTimer === null) live.push(entry);
    }
    if (live.length === 0) return;
    this.clearDebounce(share);
    share.debounce = this.clock.setTimer(() => {
      share.debounce = null;
      this.request(share, RefreshReason.Watcher);
    }, this.debounceMs);
  }

  private clearDebounce(share: RepoShare): void {
    if (share.debounce === null) return;
    this.clock.clearTimer(share.debounce);
    share.debounce = null;
  }

  private clearWaiting(share: RepoShare): void {
    if (share.state.kind !== "waiting") return;
    this.clock.clearTimer(share.state.timer);
    share.state = IDLE;
  }

  // Reads: idle -> reading -> idle, or idle -> waiting (gap) -> reading.

  private gapOf(share: RepoShare): number {
    const grown = Math.min(Math.max(2 * share.lastRunMs, this.gapBaseMs), this.gapCapMs);
    const backoff = share.unchangedStreak === 0 ? 0 : Math.min(this.backoffBaseMs * 2 ** (share.unchangedStreak - 1), this.gapCapMs);
    return Math.max(grown, backoff);
  }

  /** A watcher refresh: respects the gap and the backoff. */
  private request(share: RepoShare, reason: RefreshReason): void {
    if (this.disposed) return;
    const state = share.state;
    if (state.kind === "reading") {
      state.rerun ??= reason;
      return;
    }
    if (state.kind === "waiting") return;
    if (!this.hasLiveSubscriber(share)) return;
    const wait = share.history.lastEndAt === null ? 0 : share.history.lastEndAt + this.gapOf(share) - this.clock.now();
    if (wait <= 0) {
      this.start(share, reason).catch(() => undefined);
      return;
    }
    share.state = { kind: "waiting", timer: this.clock.setTimer(() => {
      share.state = IDLE;
      this.request(share, reason);
    }, wait) };
  }

  private hasLiveSubscriber(share: RepoShare): boolean {
    for (const entry of share.subscribers) if (entry.visible) return true;
    return false;
  }

  /** A prompt refresh (focus, turn end, own write, manual): bypasses the gap. */
  private async fetch(share: RepoShare, reason: RefreshReason): Promise<void> {
    const state = share.state;
    if (state.kind === "reading") {
      state.rerun = reason;
      await state.running;
      return;
    }
    this.clearWaiting(share);
    await this.start(share, reason);
  }

  private async start(share: RepoShare, reason: RefreshReason): Promise<void> {
    const startedAt = this.clock.now();
    const running = this.readShare(share, reason);
    const reading: RepoState = { kind: "reading", running, rerun: null };
    share.state = reading;
    try {
      await running;
    } finally {
      share.lastRunMs = this.clock.now() - startedAt;
      share.history.lastEndAt = this.clock.now();
      share.state = IDLE;
      const again = reading.rerun;
      if (again !== null && !this.disposed && this.repoShares.get(share.key) === share) {
        if (again === RefreshReason.Watcher) this.request(share, again);
        else this.start(share, again).catch(() => undefined);
      }
    }
  }

  private async readShare(share: RepoShare, reason: RefreshReason): Promise<IRepoRead> {
    const sleep = (ms: number): Promise<void> => new Promise((done) => this.clock.setTimer(done, ms));
    const previous = share.history.read;
    const next = await readRepoStatus(share.repo.path, this.git, { sleep, ...(previous === null ? {} : { cached: previous.status }) });
    const changed = previous === null || !same(previous.status, next.status);
    share.unchangedStreak = reason === RefreshReason.Watcher && !changed ? share.unchangedStreak + 1 : 0;
    share.history.read = next;
    if (!this.disposed) for (const entry of [...share.subscribers]) if (entry.snapshot !== null) this.recompute(entry, reason, false);
    return next;
  }

  /** Builds the folder status from the repo reads and tells the listeners when it changed. */
  private recompute(entry: Entry, reason: RefreshReason, initiator: boolean): void {
    const reads = entry.shares.map((share) => share.history.read);
    if (reads.some((read) => read === null)) return;
    const done = reads as IRepoRead[];
    const repos: TaskFolderRepoStatus[] = done.map((read) => read.status);
    const freshness = done.some((read) => read.freshness === StatusFreshness.Cached) ? StatusFreshness.Cached : StatusFreshness.Live;
    const next: TaskFolderStatus = { projectId: entry.projectId, name: entry.name, phase: entry.phase, repos, freshness };
    const changed = statusChanged(entry.snapshot, next);
    if (initiator || entry.snapshot !== null) entry.stale = false;
    entry.snapshot = next;
    if (changed && !this.disposed) for (const listener of [...this.listeners]) listener({ status: next, reason });
  }
}
