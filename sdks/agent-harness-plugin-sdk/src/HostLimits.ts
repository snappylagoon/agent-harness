/** Only the existing limit setters are delegated; no host objects are exposed. */
export interface HostLimitBindings {
  readonly setDefaultRunningDelegates: (limit: number | undefined) => void;
  readonly setMaxModelStreams: (limit: number | undefined) => void;
}

let bindings: HostLimitBindings | undefined;

/** Host bootstrap supplies its state owners to this SDK copy. */
export function configureHostLimits(input: HostLimitBindings): void {
  const setDefaultRunningDelegates = input.setDefaultRunningDelegates;
  const setMaxModelStreams = input.setMaxModelStreams;
  if (typeof setDefaultRunningDelegates !== "function" || typeof setMaxModelStreams !== "function") {
    throw new TypeError("Host limit setters must be functions");
  }
  bindings = { setDefaultRunningDelegates, setMaxModelStreams };
}

function configured(): HostLimitBindings {
  if (bindings === undefined) throw new Error("SDK host limits are not configured by the host");
  return bindings;
}

export function setDefaultRunningDelegates(limit: number | undefined): void {
  configured().setDefaultRunningDelegates(limit);
}

export function setMaxModelStreams(limit: number | undefined): void {
  configured().setMaxModelStreams(limit);
}
