import { EventType } from "@agent-harness/event-bus";
import type { Bus, ForgeChangedPayload } from "@agent-harness/event-bus";

import { systemClock } from "../taskfolders";
import type { IClock } from "../taskfolders";
import { publishHostEvent } from "./Changes";
import { ForgeWatcher, watchId } from "./ForgeWatcher";
import type { IForgeWatcherDeps, IForgeWatchKey } from "./ForgeWatcher";

export interface IForgeWatchHost {
  readonly tenant: string;
  bus(): Promise<Bus>;
}

export interface IForgeWatchServiceOptions {
  readonly read: IForgeWatcherDeps["read"];
  readonly clock?: IClock;
  readonly random?: () => number;
  readonly maxConcurrent?: number;
}

/** The per-host service: it publishes `forge.pr_changed` with the subject given at watch time. */
export class ForgeWatchService {
  readonly watcher: ForgeWatcher;
  private readonly subjects = new Map<string, string | null>();

  constructor(host: IForgeWatchHost, options: IForgeWatchServiceOptions) {
    this.watcher = new ForgeWatcher({
      clock: options.clock ?? systemClock,
      read: options.read,
      random: options.random,
      maxConcurrent: options.maxConcurrent,
      publish: change => {
        const payload: ForgeChangedPayload = { repo: change.repo, provider: change.provider, number: change.number, revision: change.revision };
        void publishHostEvent(host, EventType.ForgePrChanged, this.subjects.get(watchId(change)) ?? null, { ...payload });
      },
    });
  }

  watch(key: IForgeWatchKey, clientId: string, subject: string | null): number {
    this.subjects.set(watchId(key), subject);
    return this.watcher.watch(key, clientId);
  }

  refresh(key: IForgeWatchKey): void {
    this.watcher.refresh(key);
  }

  unwatch(key: IForgeWatchKey, clientId: string): void {
    this.watcher.unwatch(key, clientId);
  }

  dispose(): void {
    this.watcher.dispose();
    this.subjects.clear();
  }
}

const services = new WeakMap<object, ForgeWatchService>();

/** The first call for a host sets the options; later calls reuse the service. */
export function forgeWatchOf(host: IForgeWatchHost, options?: IForgeWatchServiceOptions): ForgeWatchService {
  let service = services.get(host);
  if (service === undefined) {
    if (options === undefined) throw new Error("forgeWatchOf: options are required on the first call for a host");
    service = new ForgeWatchService(host, options);
    services.set(host, service);
  }
  return service;
}

export function disposeForgeWatch(host: object): void {
  services.get(host)?.dispose();
  services.delete(host);
}
