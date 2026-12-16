import type { IWorktreeScan } from "./WorktreeScan";

/**
 * The life of the scan of one repository, as one state and one pure transition function (AGENTS.md, "state machines").
 *
 * | state \ event | Requested (fresh) | Requested (old) | Invalidated        | Succeeded      | Unchanged      | Failed          |
 * |---------------|-------------------|-----------------|--------------------|----------------|----------------|-----------------|
 * | idle          | scanning          | scanning        | idle               | idle           | idle           | idle            |
 * | scanning      | scanning          | scanning        | scanning (again)   | fresh / stale* | fresh / stale* | failed (kept)   |
 * | fresh         | fresh             | scanning        | stale              | fresh          | fresh          | fresh           |
 * | stale         | scanning          | scanning        | stale              | stale          | stale          | stale           |
 * | failed        | scanning          | scanning        | failed             | failed         | failed         | failed          |
 *
 * `*` stale when an Invalidated came while the scan ran (`again`), else fresh. An event that does not fit the state is a late one: it is
 * ignored. `failed` keeps the last good scan, so a failed scan never turns the list into "everything is gone".
 */
export const ScanPhase = { Idle: "idle", Scanning: "scanning", Fresh: "fresh", Stale: "stale", Failed: "failed" } as const;
export type ScanPhase = (typeof ScanPhase)[keyof typeof ScanPhase];

/** A scan with the fingerprint of the files it was made from. */
export interface IKnownScan {
  readonly scan: IWorktreeScan;
  readonly fingerprint: string;
}

export type ScanState =
  | { readonly phase: typeof ScanPhase.Idle }
  | { readonly phase: typeof ScanPhase.Scanning; readonly last: IKnownScan | null; readonly again: boolean }
  | { readonly phase: typeof ScanPhase.Fresh; readonly known: IKnownScan; readonly at: number }
  | { readonly phase: typeof ScanPhase.Stale; readonly known: IKnownScan }
  | { readonly phase: typeof ScanPhase.Failed; readonly last: IKnownScan | null; readonly error: string; readonly at: number };

export const ScanEventKind = { Requested: "requested", Invalidated: "invalidated", Succeeded: "succeeded", Unchanged: "unchanged", Failed: "failed" } as const;
export type ScanEventKind = (typeof ScanEventKind)[keyof typeof ScanEventKind];

export type ScanEvent =
  | { readonly kind: typeof ScanEventKind.Requested; readonly now: number; readonly ttlMs: number }
  | { readonly kind: typeof ScanEventKind.Invalidated }
  | { readonly kind: typeof ScanEventKind.Succeeded; readonly known: IKnownScan; readonly now: number }
  | { readonly kind: typeof ScanEventKind.Unchanged; readonly now: number }
  | { readonly kind: typeof ScanEventKind.Failed; readonly error: string; readonly now: number };

export const IDLE_SCAN: ScanState = { phase: ScanPhase.Idle };

/** The last good scan of a state, or null. */
export function lastGood(state: ScanState): IKnownScan | null {
  switch (state.phase) {
    case ScanPhase.Fresh:
    case ScanPhase.Stale:
      return state.known;
    case ScanPhase.Scanning:
    case ScanPhase.Failed:
      return state.last;
    case ScanPhase.Idle:
      return null;
  }
}

export function reduceScan(state: ScanState, event: ScanEvent): ScanState {
  switch (event.kind) {
    case ScanEventKind.Requested:
      switch (state.phase) {
        case ScanPhase.Scanning:
          return state;
        case ScanPhase.Fresh:
          return event.now - state.at < event.ttlMs ? state : { phase: ScanPhase.Scanning, last: state.known, again: false };
        default:
          return { phase: ScanPhase.Scanning, last: lastGood(state), again: false };
      }
    case ScanEventKind.Invalidated:
      switch (state.phase) {
        case ScanPhase.Scanning:
          return { ...state, again: true };
        case ScanPhase.Fresh:
          return { phase: ScanPhase.Stale, known: state.known };
        default:
          return state;
      }
    case ScanEventKind.Succeeded:
      return state.phase !== ScanPhase.Scanning ? state : state.again ? { phase: ScanPhase.Stale, known: event.known } : { phase: ScanPhase.Fresh, known: event.known, at: event.now };
    case ScanEventKind.Unchanged:
      if (state.phase !== ScanPhase.Scanning || state.last === null) return state;
      return state.again ? { phase: ScanPhase.Stale, known: state.last } : { phase: ScanPhase.Fresh, known: state.last, at: event.now };
    case ScanEventKind.Failed:
      return state.phase === ScanPhase.Scanning ? { phase: ScanPhase.Failed, last: state.last, error: event.error, at: event.now } : state;
  }
}
