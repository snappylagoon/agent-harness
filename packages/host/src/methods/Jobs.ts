
import type { SessionJob } from "@agent-harness/sessions";
import { cancelJob, getJob, listJobs } from "@agent-harness/sessions/services";
import type { CancelJobInput, CancelJobOutput, GetJobInput, ListJobsInput } from "@agent-harness/sessions/services";
import type { OpsHost } from "./Context";

export async function hostListJobs(host: OpsHost, input: ListJobsInput): Promise<SessionJob[]> {
  return [...(await host.withEnv((env) => listJobs(env, input)))];
}

export async function hostGetJob(host: OpsHost, input: GetJobInput): Promise<SessionJob> {
  return await host.withEnv((env) => getJob(env, input));
}

export async function hostCancelJob(host: OpsHost, input: CancelJobInput): Promise<CancelJobOutput> {
  return await host.withEnv((env) => cancelJob(env, input));
}
