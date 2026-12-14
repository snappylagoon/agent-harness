import type { AiCaller } from "@agent-harness/core";
import type { CreateSelfEditInput } from "@agent-harness/core";
import { selfEditSourceMerged, type SelfEditJob } from "@agent-harness/core";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { SelfEditJobsService, type SelfEditCommandInput } from "@agent-harness/sessions/services";
import type { IHost } from "../Host";
type SelfEditHost = Pick<IHost, "kernel" | "tenant" | "withEnv">;
export type SelfEditCallerInput = { readonly caller: AiCaller };
async function run(host: SelfEditHost, work: (service: SelfEditJobsService) => Promise<SelfEditJob>): Promise<SelfEditJob> {
  return host.withEnv(env => work(new SelfEditJobsService({ uow: env.uow, tenant: host.tenant, access: liveAccess(host.kernel.root), ...(env.redactor === null ? {} : { redactor: env.redactor }) })));
}
export function hostCreateSelfEditJob(host: SelfEditHost, input: SelfEditCallerInput & CreateSelfEditInput): Promise<SelfEditJob> {
  const { caller, ...request } = input;
  return run(host, s => s.create(caller, request));
}
export function hostGetSelfEditJob(host: SelfEditHost, input: SelfEditCallerInput & { readonly jobId: string }): Promise<SelfEditJob> {
  return run(host, s => s.get(input.caller, input.jobId));
}
export function hostCancelSelfEditJob(host: SelfEditHost, input: SelfEditCallerInput & SelfEditCommandInput): Promise<SelfEditJob> {
  return run(host, s => s.cancel(input.caller, input));
}
export function hostRetrySelfEditJob(host: SelfEditHost, input: SelfEditCallerInput & SelfEditCommandInput): Promise<SelfEditJob> {
  return run(host, s => s.retry(input.caller, input));
}
/** Public projection: no paths, internal receipts, credential references, or arbitrary lifecycle payloads. */
export function selfEditJobStatus(job: SelfEditJob) {
  return { jobId: job.jobId, requestId: job.requestId, sessionId: job.sessionId, issueId: job.issueId,
    phase: job.phase, attempt: job.attempt, revision: job.revision, deadline: job.deadline,
    authorization: { worktree: job.authorization.worktree, envCopy: job.authorization.envCopy, localMerge: job.authorization.localMerge,
      restart: job.authorization.restart, executionMode: job.authorization.executionMode },
    sourceMerged: selfEditSourceMerged(job),
  };
}
