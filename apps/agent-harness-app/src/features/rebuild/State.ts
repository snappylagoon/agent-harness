// The rebuild of the desktop app, as one state machine.
//
// The runner (`scripts/RebuildDesktop.ts`) owns the transitions and writes the state to a status file; the app reads it. Both use the
// reducer below, so the two sides agree on what is legal.
//
//   idle | done | failed | canceled --start--> building(prepare, hook, install, build)
//   building --phase--> building        building --built--> ready_to_swap
//   ready_to_swap --go--> swapping      swapping --finished--> done
//   building | ready_to_swap | swapping --fail--> failed
//   building | ready_to_swap --cancel--> canceled
//   done | failed | canceled --ack--> idle
//
// Any other pair is a stale event: the state stays as it is.

import { assertNever } from "@agent-harness/client-sdk";
import { plainWindowsPath } from "./Plan";

export const RebuildState = {
  Idle: "idle",
  Building: "building",
  ReadyToSwap: "ready_to_swap",
  Swapping: "swapping",
  Done: "done",
  Failed: "failed",
  Canceled: "canceled",
} as const;
export type RebuildState = (typeof RebuildState)[keyof typeof RebuildState];

export const RebuildPhase = { Prepare: "prepare", Hook: "hook", Install: "install", Build: "build" } as const;
export type RebuildPhase = (typeof RebuildPhase)[keyof typeof RebuildPhase];

export const REBUILD_PHASES: readonly RebuildPhase[] = [RebuildPhase.Prepare, RebuildPhase.Hook, RebuildPhase.Install, RebuildPhase.Build];

/** A status file older than this many milliseconds was left by a runner that is gone (the runner writes one every few seconds). */
export const REBUILD_STALE_MS = 30_000;
/** A profile name: one plain word, as the runner and the native command both check it. The empty string means the default profile. */
export const PROFILE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

type Run = { readonly profile: string; readonly ref: string; readonly startedAt: number; readonly updatedAt: number };

export type RebuildStatus =
  | { readonly state: typeof RebuildState.Idle }
  | (Run & { readonly state: typeof RebuildState.Building; readonly phase: RebuildPhase; readonly slot: string })
  | (Run & { readonly state: typeof RebuildState.ReadyToSwap; readonly slot: string; readonly commit: string })
  | (Run & { readonly state: typeof RebuildState.Swapping; readonly commit: string })
  | (Run & { readonly state: typeof RebuildState.Done; readonly commit: string; readonly endedAt: number })
  | (Run & { readonly state: typeof RebuildState.Failed; readonly step: string; readonly error: string; readonly endedAt: number })
  | (Run & { readonly state: typeof RebuildState.Canceled; readonly endedAt: number });

export const RebuildEventKind = {
  Start: "start",
  Phase: "phase",
  Built: "built",
  Go: "go",
  Finished: "finished",
  Fail: "fail",
  Cancel: "cancel",
  Ack: "ack",
  Beat: "beat",
} as const;

export type RebuildEvent =
  | { readonly kind: typeof RebuildEventKind.Start; readonly profile: string; readonly ref: string; readonly slot: string; readonly now: number }
  | { readonly kind: typeof RebuildEventKind.Phase; readonly phase: RebuildPhase; readonly now: number }
  | { readonly kind: typeof RebuildEventKind.Built; readonly commit: string; readonly now: number }
  | { readonly kind: typeof RebuildEventKind.Go; readonly now: number }
  | { readonly kind: typeof RebuildEventKind.Finished; readonly now: number }
  | { readonly kind: typeof RebuildEventKind.Fail; readonly step: string; readonly error: string; readonly now: number }
  | { readonly kind: typeof RebuildEventKind.Cancel; readonly now: number }
  | { readonly kind: typeof RebuildEventKind.Ack }
  | { readonly kind: typeof RebuildEventKind.Beat; readonly now: number };

export const IDLE: RebuildStatus = { state: RebuildState.Idle };

const runOf = (status: Exclude<RebuildStatus, { state: typeof RebuildState.Idle }>, now: number): Run => ({
  profile: status.profile,
  ref: status.ref,
  startedAt: status.startedAt,
  updatedAt: now,
});

/** The only place the state changes. A pair that is not in the table above gives back the same status. */
export function stepRebuild(status: RebuildStatus, event: RebuildEvent): RebuildStatus {
  switch (event.kind) {
    case RebuildEventKind.Start:
      return status.state === RebuildState.Building || status.state === RebuildState.ReadyToSwap || status.state === RebuildState.Swapping
        ? status
        : { state: RebuildState.Building, phase: RebuildPhase.Prepare, slot: event.slot, profile: event.profile, ref: event.ref, startedAt: event.now, updatedAt: event.now };
    case RebuildEventKind.Phase:
      return status.state === RebuildState.Building ? { ...status, phase: event.phase, updatedAt: event.now } : status;
    case RebuildEventKind.Built:
      return status.state === RebuildState.Building
        ? { ...runOf(status, event.now), state: RebuildState.ReadyToSwap, slot: status.slot, commit: event.commit }
        : status;
    case RebuildEventKind.Go:
      return status.state === RebuildState.ReadyToSwap ? { ...runOf(status, event.now), state: RebuildState.Swapping, commit: status.commit } : status;
    case RebuildEventKind.Finished:
      return status.state === RebuildState.Swapping ? { ...runOf(status, event.now), state: RebuildState.Done, commit: status.commit, endedAt: event.now } : status;
    case RebuildEventKind.Fail:
      return status.state === RebuildState.Building || status.state === RebuildState.ReadyToSwap || status.state === RebuildState.Swapping
        ? { ...runOf(status, event.now), state: RebuildState.Failed, step: event.step, error: event.error, endedAt: event.now }
        : status;
    case RebuildEventKind.Cancel:
      return status.state === RebuildState.Building || status.state === RebuildState.ReadyToSwap
        ? { ...runOf(status, event.now), state: RebuildState.Canceled, endedAt: event.now }
        : status;
    case RebuildEventKind.Ack:
      return status.state === RebuildState.Done || status.state === RebuildState.Failed || status.state === RebuildState.Canceled ? IDLE : status;
    case RebuildEventKind.Beat:
      return status.state === RebuildState.Building || status.state === RebuildState.ReadyToSwap || status.state === RebuildState.Swapping
        ? { ...status, updatedAt: event.now }
        : status;
    default:
      return assertNever(event, "rebuild event");
  }
}

export const isActive = (status: RebuildStatus): boolean =>
  status.state === RebuildState.Building || status.state === RebuildState.ReadyToSwap || status.state === RebuildState.Swapping;

const STATES: ReadonlySet<string> = new Set(Object.values(RebuildState));

/** The status file as text. Anything that is not a status of this machine (missing, torn, from a newer build) reads as idle. */
export function parseStatus(text: string | null): RebuildStatus {
  if (text === null) return IDLE;
  try {
    const value = JSON.parse(text) as { state?: unknown };
    return typeof value === "object" && value !== null && typeof value.state === "string" && STATES.has(value.state) ? (value as RebuildStatus) : IDLE;
  } catch {
    return IDLE;
  }
}

/** What the app shows: an active status whose runner stopped writing is a failure, not an endless wait. */
export function viewOf(status: RebuildStatus, now: number): RebuildStatus {
  if (!isActive(status) || status.state === RebuildState.Idle) return status;
  if (now - status.updatedAt <= REBUILD_STALE_MS) return status;
  return stepRebuild(status, { kind: RebuildEventKind.Fail, step: "runner", error: "the rebuild stopped answering (its process is gone)", now });
}

export const canStart = (status: RebuildStatus): boolean => !isActive(status);
export const canCancel = (status: RebuildStatus): boolean => status.state === RebuildState.Building || status.state === RebuildState.ReadyToSwap;
export const canSwap = (status: RebuildStatus): boolean => status.state === RebuildState.ReadyToSwap;
export const canAck = (status: RebuildStatus): boolean => status.state === RebuildState.Done || status.state === RebuildState.Failed || status.state === RebuildState.Canceled;

/**
 * The slot to build in. The running app keeps its executable locked, so a build never goes into the folder the app runs from: two
 * slots take turns.
 */
export function slotFor(runningRoot: string, slots: readonly [string, string]): string {
  const norm = (path: string): string => plainWindowsPath(path).replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return norm(runningRoot) === norm(slots[0]) ? slots[1] : slots[0];
}
