import type { SelfEditJob } from "@agent-harness/core";
export interface ISelfEditJobs {
  get(tenant: string, jobId: string): Promise<SelfEditJob | null>;
  byRequest(tenant: string, callerId: string, requestId: string): Promise<SelfEditJob | null>;
  /** Private startup/replay scan, scoped by tenant; never a public status-list endpoint. */
  page(tenant: string, afterJobId: string | null, limit: number): Promise<readonly SelfEditJob[]>;
  add(job: SelfEditJob): Promise<SelfEditJob>;
  /** Atomic compare-and-set. Emits only when this write wins, in the same transaction. */
  update(job: SelfEditJob, expectedRevision: number): Promise<boolean>;
}
