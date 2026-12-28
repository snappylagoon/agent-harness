
export const CommunityState = {
  Available: "available",
  Downloading: "downloading",
  AwaitingApproval: "awaiting_approval",
  InstalledDisabled: "installed_disabled",
  Enabled: "enabled",
  UpdateAvailable: "update_available",
  Removing: "removing",
  Failed: "failed",
} as const;
export type CommunityState = (typeof CommunityState)[keyof typeof CommunityState];

export const CommunityFlow = { Install: "install", Update: "update" } as const;
export type CommunityFlow = (typeof CommunityFlow)[keyof typeof CommunityFlow];

type Pending = { readonly flow: CommunityFlow;  readonly enabled: boolean };

export type CommunityStateValue =
  | { readonly state: typeof CommunityState.Available }
  | ({ readonly state: typeof CommunityState.Downloading } & Pending)
  | ({ readonly state: typeof CommunityState.AwaitingApproval } & Pending)
  | { readonly state: typeof CommunityState.InstalledDisabled }
  | { readonly state: typeof CommunityState.Enabled }
  | { readonly state: typeof CommunityState.UpdateAvailable; readonly enabled: boolean }
  | { readonly state: typeof CommunityState.Removing }
  | { readonly state: typeof CommunityState.Failed; readonly reason: string; readonly previous: Exclude<CommunityStateValue, { readonly state: typeof CommunityState.Failed }> };

export const CommunityEvent = {
  Install: "install",
  Downloaded: "downloaded",
  Approved: "approved",
  Declined: "declined",
  Enable: "enable",
  Disable: "disable",
  UpdateFound: "update_found",
  Update: "update",
  Remove: "remove",
  Removed: "removed",
  Fail: "fail",
  Retry: "retry",
} as const;
export type CommunityEvent = (typeof CommunityEvent)[keyof typeof CommunityEvent];

export type CommunityEventPayload = { readonly event: typeof CommunityEvent.Fail; readonly reason: string } | { readonly event: Exclude<CommunityEvent, typeof CommunityEvent.Fail> };

export const initialCommunityState: CommunityStateValue = { state: CommunityState.Available };

const at = <S extends CommunityState>(state: S): Extract<CommunityStateValue, { readonly state: S }> => ({ state }) as Extract<CommunityStateValue, { readonly state: S }>;

export function reduceCommunity(current: CommunityStateValue, input: CommunityEventPayload): CommunityStateValue {
  switch (input.event) {
    case CommunityEvent.Install:
      return current.state === CommunityState.Available ? { state: CommunityState.Downloading, flow: CommunityFlow.Install, enabled: false } : current;
    case CommunityEvent.Update:
      return current.state === CommunityState.UpdateAvailable ? { state: CommunityState.Downloading, flow: CommunityFlow.Update, enabled: current.enabled } : current;
    case CommunityEvent.Downloaded:
      return current.state === CommunityState.Downloading ? { state: CommunityState.AwaitingApproval, flow: current.flow, enabled: current.enabled } : current;
    case CommunityEvent.Approved:
      return current.state === CommunityState.AwaitingApproval ? (current.enabled ? at(CommunityState.Enabled) : at(CommunityState.InstalledDisabled)) : current;
    case CommunityEvent.Declined:
      if (current.state !== CommunityState.AwaitingApproval) {
        return current;
      }
      return current.flow === CommunityFlow.Install ? at(CommunityState.Available) : { state: CommunityState.UpdateAvailable, enabled: current.enabled };
    case CommunityEvent.Enable:
      if (current.state === CommunityState.InstalledDisabled) {
        return at(CommunityState.Enabled);
      }
      return current.state === CommunityState.UpdateAvailable && !current.enabled ? { ...current, enabled: true } : current;
    case CommunityEvent.Disable:
      if (current.state === CommunityState.Enabled) {
        return at(CommunityState.InstalledDisabled);
      }
      return current.state === CommunityState.UpdateAvailable && current.enabled ? { ...current, enabled: false } : current;
    case CommunityEvent.UpdateFound:
      if (current.state === CommunityState.Enabled || current.state === CommunityState.InstalledDisabled) {
        return { state: CommunityState.UpdateAvailable, enabled: current.state === CommunityState.Enabled };
      }
      return current;
    case CommunityEvent.Remove:
      return current.state === CommunityState.InstalledDisabled || current.state === CommunityState.Enabled || current.state === CommunityState.UpdateAvailable ? at(CommunityState.Removing) : current;
    case CommunityEvent.Removed:
      return current.state === CommunityState.Removing ? at(CommunityState.Available) : current;
    case CommunityEvent.Fail:
      return current.state === CommunityState.Downloading || current.state === CommunityState.AwaitingApproval || current.state === CommunityState.Removing
        ? { state: CommunityState.Failed, reason: input.reason, previous: current }
        : current;
    case CommunityEvent.Retry:
      return current.state === CommunityState.Failed ? current.previous : current;
  }
}

export const CommunityAction = {
  Install: "install",
  Approve: "approve",
  Decline: "decline",
  Enable: "enable",
  Disable: "disable",
  Update: "update",
  Remove: "remove",
  Retry: "retry",
} as const;
export type CommunityAction = (typeof CommunityAction)[keyof typeof CommunityAction];

export function communityActions(current: CommunityStateValue): readonly CommunityAction[] {
  switch (current.state) {
    case CommunityState.Available:
      return [CommunityAction.Install];
    case CommunityState.Downloading:
    case CommunityState.Removing:
      return [];
    case CommunityState.AwaitingApproval:
      return [CommunityAction.Approve, CommunityAction.Decline];
    case CommunityState.InstalledDisabled:
      return [CommunityAction.Enable, CommunityAction.Remove];
    case CommunityState.Enabled:
      return [CommunityAction.Disable, CommunityAction.Remove];
    case CommunityState.UpdateAvailable:
      return [CommunityAction.Update, current.enabled ? CommunityAction.Disable : CommunityAction.Enable, CommunityAction.Remove];
    case CommunityState.Failed:
      return [CommunityAction.Retry];
  }
}
