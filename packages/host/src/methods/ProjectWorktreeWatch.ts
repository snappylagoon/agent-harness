import { EventType } from "@agent-harness/event-bus";
import type { Bus } from "@agent-harness/event-bus";
import { WorktreeScanner } from "@agent-harness/plugin-projects";

import { WorktreeAdminWatcher } from "../taskfolders";
import type { IWorktreeAdminWatcherOptions } from "../taskfolders";
import { publishHostEvent } from "./Changes";

export interface IWorktreeWatchHost {
  readonly tenant: string;
  bus(): Promise<Bus>;
}

export interface IWorktreeWatchOptions {
  readonly scanner?: WorktreeScanner;
  readonly watcher?: Omit<IWorktreeAdminWatcherOptions, "onChange">;
}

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

  watch(projectId: string, commonDirs: readonly string[]): void {
    for (const dir of commonDirs) this.watcher.track(projectId, dir);
  }

  dispose(): void {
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
