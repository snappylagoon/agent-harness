import { EventType } from "@agent-harness/event-bus";
import type { Bus } from "@agent-harness/event-bus";
import { WorktreeScanner } from "@agent-harness/plugin-projects";

import { systemClock, WorktreeAdminWatcher } from "../taskfolders";
import type { IClock, IWorktreeAdminWatcherOptions } from "../taskfolders";
import { publishHostEvent } from "./Changes";

/** One project.worktrees_changed per project per window (trailing): a burst of changes publishes once. */
export const WORKTREE_EVENT_WINDOW_MS = 500;

export interface IWorktreeWatchHost {
  readonly tenant: string;
  bus(): Promise<Bus>;
}

export interface IWorktreeWatchOptions {
  readonly scanner?: WorktreeScanner;
  readonly watcher?: Omit<IWorktreeAdminWatcherOptions, "onChange">;
  readonly clock?: IClock;
  readonly windowMs?: number;
}

export class WorktreeWatchService {
  readonly scanner: WorktreeScanner;
  private readonly watcher: WorktreeAdminWatcher;
  private readonly clock: IClock;
  private readonly windowMs: number;
  private readonly pending = new Map<string, unknown>();

  constructor(private readonly host: IWorktreeWatchHost, options: IWorktreeWatchOptions = {}) {
    this.scanner = options.scanner ?? new WorktreeScanner();
    this.clock = options.clock ?? systemClock;
    this.windowMs = options.windowMs ?? WORKTREE_EVENT_WINDOW_MS;
    this.watcher = new WorktreeAdminWatcher({
      ...options.watcher,
      onChange: ({ commonDir, projectIds }) => {
        this.scanner.invalidateRepo(commonDir);
        for (const projectId of projectIds) this.announce(projectId);
      },
    });
  }

  watch(projectId: string, commonDirs: readonly string[]): void {
    for (const dir of commonDirs) this.watcher.track(projectId, dir);
  }

  private announce(projectId: string): void {
    if (this.pending.has(projectId)) return;
    this.pending.set(projectId, this.clock.setTimer(() => {
      this.pending.delete(projectId);
      void publishHostEvent(this.host, EventType.ProjectWorktreesChanged, projectId, { project_id: projectId });
    }, this.windowMs));
  }

  dispose(): void {
    for (const timer of this.pending.values()) this.clock.clearTimer(timer);
    this.pending.clear();
    this.watcher.dispose();
  }
}

const services = new WeakMap<object, WorktreeWatchService>();

export function worktreeWatchOf(host: IWorktreeWatchHost, options?: IWorktreeWatchOptions): WorktreeWatchService {
  let service = services.get(host);
  if (service === undefined) {
    service = new WorktreeWatchService(host, options);
    services.set(host, service);
  }
  return service;
}

export function disposeWorktreeWatch(host: object): void {
  services.get(host)?.dispose();
  services.delete(host);
}
