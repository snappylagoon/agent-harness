import type { AiJobState } from "@agent-harness/agent/tools/Jobs";
import type { SessionJob, SessionJobDelivery } from "../records";

/** `ISessionJobRepository`: the background jobs of the sessions, written when they start and closed once. */
export interface ISessionJobRepository {
  add(job: SessionJob): Promise<void>;

  /** The job; `lock` holds it until the unit of work ends (no-op where there is no row lock). */
  get(jobId: string, options?: { readonly lock?: boolean }): Promise<SessionJob | null>;

  save(job: SessionJob): Promise<void>;

  /** A session's jobs, newest first (`limit`: 200). */
  listBySession(
    sessionId: string,
    options?: { readonly states?: readonly AiJobState[]; readonly limit?: number },
  ): Promise<readonly SessionJob[]>;

  /** The jobs still `running`, oldest first: what a sweeper checks for a process that is gone. */
  running(options?: { readonly limit?: number }): Promise<readonly SessionJob[]>;

  /** The running jobs of one worker. */
  runningOf(workerId: string): Promise<readonly SessionJob[]>;

  /**
   * Close a `running` job, once and atomically: `false` when it was closed first (a cancel, a sweep). The loaded job, if
   * there is one, shows the change.
   */
  finish(
    jobId: string,
    end: {
      readonly state: AiJobState;
      readonly output?: string | null;
      readonly error?: string | null;
      readonly at: Date;
    },
  ): Promise<boolean>;

  /** `finish` as `lost`, for a job whose worker stopped. */
  markLost(jobId: string, at: Date): Promise<boolean>;

  /**
   * Claim a closed job's delivery, once and atomically: `true` for the one caller that set `deliveredAt`, `false` for any
   * other, at the same moment or later. The claim is a lease (`DELIVERY_LEASE_SECONDS`): one that was never followed by a recorded
   * delivery (its deliverer died) can be claimed again once the lease lapsed. The claim is part of the caller's transaction.
   */
  claimDelivery(jobId: string, at: Date): Promise<boolean>;

  /** Write what the claimed delivery did. */
  recordDelivery(jobId: string, delivery: SessionJobDelivery, deliveredTurnId: string | null): Promise<void>;

  /** Closed jobs whose delivery is `undelivered` at `at` (default: now): never claimed, or claimed and abandoned. Oldest first. */
  undelivered(options?: { readonly limit?: number; readonly at?: Date }): Promise<readonly SessionJob[]>;
}
