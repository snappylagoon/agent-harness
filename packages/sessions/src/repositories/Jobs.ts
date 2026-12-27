import type { AiJobState } from "@agent-harness/agent";
import type { SessionJob, SessionJobDelivery } from "../records";

export interface ISessionJobRepository {
  add(job: SessionJob): Promise<void>;

  get(jobId: string, options?: { readonly lock?: boolean }): Promise<SessionJob | null>;

  save(job: SessionJob): Promise<void>;

  countRunning(sessionId: string, subAgents: boolean): Promise<number>;

  listBySession(
    sessionId: string,
    options?: { readonly states?: readonly AiJobState[]; readonly limit?: number },
  ): Promise<readonly SessionJob[]>;

  running(options?: { readonly limit?: number }): Promise<readonly SessionJob[]>;

  runningOf(workerId: string): Promise<readonly SessionJob[]>;

  finish(
    jobId: string,
    end: {
      readonly state: AiJobState;
      readonly output?: string | null;
      readonly error?: string | null;
      readonly at: Date;
    },
  ): Promise<boolean>;

  markLost(jobId: string, at: Date): Promise<boolean>;

  claimDelivery(jobId: string, at: Date): Promise<boolean>;

  recordDelivery(jobId: string, delivery: SessionJobDelivery, deliveredTurnId: string | null): Promise<void>;

  undelivered(options?: { readonly limit?: number; readonly at?: Date }): Promise<readonly SessionJob[]>;
}
