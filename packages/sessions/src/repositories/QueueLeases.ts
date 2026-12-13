import type { SessionQueueLease } from "../records";

/** `ISessionQueueLeaseRepository`: the edit lease of a session's queue (`records/QueueLease.ts`); at most one per session. */
export interface ISessionQueueLeaseRepository {
  /** The session's lease, expired or not: the caller reads `expiresAt` against its clock. */
  ofSession(sessionId: string): Promise<SessionQueueLease | null>;

  /** Insert a lease; the caller holds the session's lock and has seen there is none. */
  add(lease: SessionQueueLease): Promise<void>;

  /** Write the lease's time (a renewal). */
  save(lease: SessionQueueLease): Promise<void>;

  /** Remove the session's lease. */
  delete(sessionId: string): Promise<void>;

  /** Leases past their `expiresAt`, oldest first. */
  expired(now: Date, options: { readonly limit: number }): Promise<readonly SessionQueueLease[]>;
}
