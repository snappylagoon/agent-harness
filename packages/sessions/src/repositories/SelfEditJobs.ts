import type { SelfEditJob } from "@agent-harness/core";
export interface ISelfEditJobs {
  get(tenant: string, jobId: string): Promise<SelfEditJob | null>;
  byRequest(tenant: string, callerId: string, requestId: string): Promise<SelfEditJob | null>;
  page(tenant: string, afterJobId: string | null, limit: number): Promise<readonly SelfEditJob[]>;
  add(job: SelfEditJob): Promise<SelfEditJob>;
  update(job: SelfEditJob, expectedRevision: number): Promise<boolean>;
}
