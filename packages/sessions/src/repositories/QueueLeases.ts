import type { SessionQueueLease } from "../records";

export interface ISessionQueueLeaseRepository {
  ofSession(sessionId: string): Promise<SessionQueueLease | null>;

  add(lease: SessionQueueLease): Promise<void>;

  save(lease: SessionQueueLease): Promise<void>;

  delete(sessionId: string): Promise<void>;

  expired(now: Date, options: { readonly limit: number }): Promise<readonly SessionQueueLease[]>;
}
