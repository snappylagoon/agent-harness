import type { AiCaller } from "@agent-harness/core";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import type { IssueEvent } from "@agent-harness/sessions";
import { IssueService } from "@agent-harness/sessions/services";
import type { CreateIssueInput, IssueView, ListIssuesInput, UpdateIssueInput } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";

/**
 * The host's methods of issues (docs/specs/PROJECT_WORKSPACE_PLAN.md, 3.5): the board of a project and of each chat. They are the
 * `IssueService` run in a unit of work that is committed when the method returns; the service asks the access policy of the project.
 */

type IssuesHost = Pick<IHost, "kernel" | "tenant" | "withEnv">;

export type CallerInput = { readonly caller: AiCaller };

async function run<T>(host: IssuesHost, work: (service: IssueService) => Promise<T>): Promise<T> {
  return await host.withEnv((env) => work(new IssueService({ uow: env.uow, access: liveAccess(host.kernel.root), tenant: host.tenant })));
}

export async function hostCreateIssue(host: IssuesHost, input: CallerInput & CreateIssueInput): Promise<IssueView> {
  const { caller, ...rest } = input;
  return await run(host, (service) => service.create(caller, rest));
}

export async function hostGetIssue(host: IssuesHost, input: CallerInput & { readonly issueId: string }): Promise<IssueView> {
  return await run(host, (service) => service.get(input.caller, input.issueId));
}

export async function hostListIssues(host: IssuesHost, input: CallerInput & ListIssuesInput): Promise<IssueView[]> {
  const { caller, ...rest } = input;
  return [...(await run(host, (service) => service.list(caller, rest)))];
}

export async function hostUpdateIssue(host: IssuesHost, input: CallerInput & UpdateIssueInput & { readonly issueId: string }): Promise<IssueView> {
  const { caller, issueId, ...changes } = input;
  return await run(host, (service) => service.update(caller, issueId, changes));
}

export async function hostCommentIssue(host: IssuesHost, input: CallerInput & { readonly issueId: string; readonly text: string }): Promise<IssueEvent> {
  return await run(host, (service) => service.comment(input.caller, input.issueId, input.text));
}

export async function hostListIssueEvents(host: IssuesHost, input: CallerInput & { readonly issueId: string }): Promise<IssueEvent[]> {
  return [...(await run(host, (service) => service.events(input.caller, input.issueId)))];
}
