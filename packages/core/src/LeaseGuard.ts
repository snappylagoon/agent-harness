import { HostLogKind, HostLogLevel, hostLog } from "./HostLog";

/** The holder of the connection lease in the current flow, as the storage layer reports it. */
export type LeaseProbe = () => { readonly label: string } | null;

export class LeaseHeldAcrossExternalError extends Error {
  readonly code = HostLogKind.LeaseAcrossExternal;
  constructor(readonly holder: string, readonly what: string) {
    super(`"${what}" is external work started while unit "${holder}" holds the connection lease: release the lease first (unit.outside)`);
    this.name = "LeaseHeldAcrossExternalError";
  }
}

let strictExternalLease = false;
let probe: LeaseProbe = () => null;

/** Developers and tests: external work under the lease throws LeaseHeldAcrossExternalError instead of logging. Default off. */
export function setStrictExternalLease(strict: boolean): void { strictExternalLease = strict; }

/** The storage layer registers how to see the lease of the current flow (core cannot import storage). */
export function registerLeaseProbe(next: LeaseProbe): void { probe = next; }

/** Call before slow external work (a child process, the network). Strict: throws when the current flow holds the lease. Normal: logs and goes on. */
export function assertLeaseFree(what: string): void {
  const held = probe();
  if (held === null) return;
  const error = new LeaseHeldAcrossExternalError(held.label, what);
  if (strictExternalLease) throw error;
  hostLog(HostLogLevel.Warn, HostLogKind.LeaseAcrossExternal, { holder: held.label, what, stack: error.stack ?? null });
}
