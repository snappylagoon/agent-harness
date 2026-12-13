import type { SelfEditJob } from "@agent-harness/core";
/** Indexed projection plus the discriminated durable state, written together by its repository. */
export type SelfEditJobRecord = {
  readonly jobId: string; readonly tenant: string; readonly sessionId: string; readonly callerId: string;
  readonly requestId: string; readonly revision: number; readonly job: SelfEditJob;
};
export function selfEditJobRecord(job: SelfEditJob): SelfEditJobRecord {
  const { jobId, tenant, sessionId, callerId, requestId, revision } = job;
  return { jobId, tenant, sessionId, callerId, requestId, revision, job };
}
