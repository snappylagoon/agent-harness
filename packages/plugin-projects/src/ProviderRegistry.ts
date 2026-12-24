import type { ProviderId } from "@agent-harness/core";
import type { ChangeRequestProvider } from "./ChangeRequestProvider";
import type { IssueTracker } from "./IssueTracker";
import type { TrackerSource } from "./ProviderTypes";

/** One provider may serve change requests, issues or both. */
export interface IProviderRegistration {
  readonly changeRequests?: ChangeRequestProvider;
  readonly tracker?: IssueTracker;
  /** Remote hosts (lower case) this provider serves. */
  readonly hosts?: readonly string[];
}

/** Cache keys include the host, so two hosts of one provider never share an entry. */
export function cacheKey(provider: ProviderId, host: string, repo: string): string {
  return `${provider}|${host.toLowerCase()}|${repo}`;
}

export class ProviderRegistry {
  private readonly changeRequests = new Map<ProviderId, ChangeRequestProvider>();
  private readonly trackers = new Map<ProviderId, IssueTracker>();
  private readonly hostProvider = new Map<string, ProviderId>();

  register(registration: IProviderRegistration): this {
    const id = (registration.changeRequests ?? registration.tracker)?.id;
    if (id === undefined) throw new Error("a registration needs a change request provider or a tracker");
    if (registration.changeRequests) this.changeRequests.set(id, registration.changeRequests);
    if (registration.tracker) this.trackers.set(registration.tracker.id, registration.tracker);
    for (const host of registration.hosts ?? []) this.hostProvider.set(host.toLowerCase(), id);
    return this;
  }

  resolveChangeRequests(remoteHost: string): ChangeRequestProvider | null {
    const id = this.hostProvider.get(remoteHost.toLowerCase());
    return id === undefined ? null : (this.changeRequests.get(id) ?? null);
  }

  /** The project tracker setting wins; without one the tracker of the remote host is used. */
  resolveTracker(setting: TrackerSource | null | undefined, remoteHost?: string): IssueTracker | null {
    if (setting) return this.trackers.get(setting.provider) ?? null;
    if (remoteHost === undefined) return null;
    const id = this.hostProvider.get(remoteHost.toLowerCase());
    return id === undefined ? null : (this.trackers.get(id) ?? null);
  }
}
