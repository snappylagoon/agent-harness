import { HarnessAvailability } from "@agent-harness/core";

/** The state before the first probe. Not a wire value: the app shows it as "checking". */
export const UNPROBED = "unprobed" as const;

/** One lifecycle per harness. `probeId` is the id of the newest probe applied (0 before any). */
export type HarnessAvailabilityState =
  | { readonly kind: typeof UNPROBED; readonly probeId: number }
  | { readonly kind: typeof HarnessAvailability.Missing; readonly probeId: number; readonly installHint: string }
  | { readonly kind: typeof HarnessAvailability.Outdated; readonly probeId: number; readonly found: string; readonly minimum: string }
  | { readonly kind: typeof HarnessAvailability.UnsupportedVersion; readonly probeId: number; readonly found: string; readonly recorded: string }
  | { readonly kind: typeof HarnessAvailability.SignedOut; readonly probeId: number; readonly version: string }
  | { readonly kind: typeof HarnessAvailability.Ready; readonly probeId: number; readonly version: string };

/** What one probe saw, already compared with the descriptor. */
export type ProbeFinding =
  | { readonly kind: typeof HarnessAvailability.Missing; readonly installHint: string }
  | { readonly kind: typeof HarnessAvailability.Outdated; readonly found: string; readonly minimum: string }
  | { readonly kind: typeof HarnessAvailability.UnsupportedVersion; readonly found: string; readonly recorded: string }
  | { readonly kind: typeof HarnessAvailability.SignedOut; readonly version: string }
  | { readonly kind: typeof HarnessAvailability.Ready; readonly version: string };

export const AvailabilityEventKind = {
  ProbeResult: "probe_result",
  LoginFinished: "login_finished",
  InstallFinished: "install_finished",
} as const;
export type AvailabilityEventKind = (typeof AvailabilityEventKind)[keyof typeof AvailabilityEventKind];

/** Every event carries the probe that was run after it (login, install) or for it (probe). */
export type AvailabilityEvent = {
  readonly kind: AvailabilityEventKind;
  readonly probeId: number;
  readonly finding: ProbeFinding;
};

export const INITIAL_AVAILABILITY: HarnessAvailabilityState = { kind: UNPROBED, probeId: 0 };

/**
 * Transitions (docs/HARNESSES.md, "Availability and probe"):
 * - `probe_result`: any state -> the finding.
 * - `login_finished`: only from `signed_out` -> the finding (`ready` when the probe is ok); else ignored.
 * - `install_finished`: only from `missing` -> the finding (the next probe state); else ignored.
 * - a probe id older than the newest applied: ignored, the same object comes back.
 */
export function reduceAvailability(state: HarnessAvailabilityState, event: AvailabilityEvent): HarnessAvailabilityState {
  if (event.probeId < state.probeId) {
    return state;
  }
  switch (event.kind) {
    case AvailabilityEventKind.ProbeResult:
      return { ...event.finding, probeId: event.probeId };
    case AvailabilityEventKind.LoginFinished:
      return state.kind === HarnessAvailability.SignedOut ? { ...event.finding, probeId: event.probeId } : state;
    case AvailabilityEventKind.InstallFinished:
      return state.kind === HarnessAvailability.Missing ? { ...event.finding, probeId: event.probeId } : state;
    default: {
      const never: never = event.kind;
      return never;
    }
  }
}

export interface AvailabilityFlags {
  readonly canStart: boolean;
  readonly canSignIn: boolean;
  readonly canInstall: boolean;
}

/** What the person can do, derived from the state: never stored. */
export function availabilityFlags(state: HarnessAvailabilityState): AvailabilityFlags {
  return {
    canStart: state.kind === HarnessAvailability.Ready,
    canSignIn: state.kind === HarnessAvailability.SignedOut,
    canInstall: state.kind === HarnessAvailability.Missing || state.kind === HarnessAvailability.Outdated,
  };
}
