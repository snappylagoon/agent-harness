import { EventType } from "@agent-harness/event-bus";
import type { Bus } from "@agent-harness/event-bus";
import { WorktreeScanner } from "@agent-harness/plugin-projects";

import { WorktreeAdminWatcher } from "../taskfolders";
import type { IWorktreeAdminWatcherOptions } from "../taskfolders";
import { publishHostEvent } from "./Changes";

/** What the watch service needs of the host. */
export interface IWorktreeWatchHost {
  readonly tenant: string;
  bus(): Promise<Bus>;
}

export interface IWorktreeWatchOptions {
  readonly scanner?: WorktreeScanner;
  readonly watcher?: Omit<IWorktreeAdminWatcherOptions, "onChange">;
}

/**
 * The worktree scans of the host and the watch that keeps them true (docs/PROJECTS.md, "How worktrees are found"). One scanner serves every
 * project call. When the git admin files of a repository change, the scans of it are marked old first, then the host announces
 * `project.worktrees_changed` for each project that looked at it; the app refreshes through its one bus path.
 */
export class WorktreeWatchService {
  readonly scanner: WorktreeScanner;
  private readonly watcher: WorktreeAdminWatcher;

  constructor(private readonly host: IWorktreeWatchHost, options: IWorktreeWatchOptions = {}) {
    this.scanner = options.scanner ?? new WorktreeScanner();
    this.watcher = new WorktreeAdminWatcher({
      ...options.watcher,
      onChange: ({ commonDir, projectIds }) => {
        this.scanner.invalidateRepo(commonDir);
        for (const projectId of projectIds) void publishHostEvent(this.host, EventType.ProjectWorktreesChanged, projectId, { project_id: projectId });
      },
    });
  }

  /** The project looked at repositories with these git common dirs: watch them. */
  watch(projectId: string, commonDirs: readonly string[]): void {
    for (const dir of commonDirs) this.watcher.track(projectId, dir);
  }

  dispose(): void {
    this.watcher.dispose();
  }
}

const services = new WeakMap<object, WorktreeWatchService>();

/** The one watch service of a host, made at first use. */
export function worktreeWatchOf(host: IWorktreeWatchHost, options?: IWorktreeWatchOptions): WorktreeWatchService {
  let service = services.get(host);
  if (service === undefined) {
    service = new WorktreeWatchService(host, options);
    services.set(host, service);
  }
  return service;
}

/** Stops the watch of a host, when it made one. */
export function disposeWorktreeWatch(host: object): void {
  services.get(host)?.dispose();
  services.delete(host);
}
