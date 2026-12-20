import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import type { IssueEvent, ISessionUnitOfWork, Milestone } from "@agent-harness/sessions";
import { IssueService, SessionRefused } from "@agent-harness/sessions/services";
import type { CreateIssueInput, CreateMilestoneInput, IssueView, ListIssuesInput, MilestoneView, UpdateIssueInput, UpdateMilestoneInput } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";


type IssuesHost = Pick<IHost, "kernel" | "tenant" | "withEnv">;

export type CallerInput = { readonly caller: AiCaller };

const TASK_BOARD_PLUGIN_ID = "task-board";

interface TaskBoardRunner {
  create(uow: ISessionUnitOfWork, caller: AiCaller, input: CreateIssueInput): Promise<IssueView>;
  get(uow: ISessionUnitOfWork, caller: AiCaller, issueId: string): Promise<IssueView>;
  list(uow: ISessionUnitOfWork, caller: AiCaller, input: ListIssuesInput): Promise<readonly IssueView[]>;
  update(uow: ISessionUnitOfWork, caller: AiCaller, issueId: string, changes: UpdateIssueInput): Promise<IssueView>;
  comment(uow: ISessionUnitOfWork, caller: AiCaller, issueId: string, text: string): Promise<IssueEvent>;
  createMilestone(uow: ISessionUnitOfWork, caller: AiCaller, input: CreateMilestoneInput): Promise<Milestone>;
  listMilestones(uow: ISessionUnitOfWork, caller: AiCaller, projectId: string): Promise<readonly MilestoneView[]>;
  updateMilestone(uow: ISessionUnitOfWork, caller: AiCaller, input: UpdateMilestoneInput): Promise<Milestone>;
  events(uow: ISessionUnitOfWork, caller: AiCaller, issueId: string): Promise<readonly IssueEvent[]>;
}

function resolveRunner(host: IssuesHost): TaskBoardRunner {
  const service = host.kernel.root.get("taskBoard") as TaskBoardRunner | undefined;
  if (service !== undefined) {
    return service;
  }
  const hasPluginRow = host.kernel.snapshot().plugins.some((plugin) => plugin.id === TASK_BOARD_PLUGIN_ID);
  if (hasPluginRow) {
    throw new SessionRefused(AiErrorCode.PluginDisabled, "Task Board plugin is disabled");
  }
  const fallback = (uow: ISessionUnitOfWork) => new IssueService({ uow, access: liveAccess(host.kernel.root), tenant: host.tenant });
  return {
    create: (uow, caller, input) => fallback(uow).create(caller, input),
    get: (uow, caller, issueId) => fallback(uow).get(caller, issueId),
    list: (uow, caller, input) => fallback(uow).list(caller, input),
    update: (uow, caller, issueId, changes) => fallback(uow).update(caller, issueId, changes),
    comment: (uow, caller, issueId, text) => fallback(uow).comment(caller, issueId, text),
    createMilestone: (uow, caller, input) => fallback(uow).createMilestone(caller, input),
    listMilestones: (uow, caller, projectId) => fallback(uow).listMilestones(caller, projectId),
    updateMilestone: (uow, caller, input) => fallback(uow).updateMilestone(caller, input),
    events: (uow, caller, issueId) => fallback(uow).events(caller, issueId),
  };
}

async function run<T>(host: IssuesHost, work: (runner: TaskBoardRunner, uow: ISessionUnitOfWork) => Promise<T>): Promise<T> {
  const runner = resolveRunner(host);
  return await host.withEnv((env) => work(runner, env.uow));
}

export async function hostCreateIssue(host: IssuesHost, input: CallerInput & CreateIssueInput): Promise<IssueView> {
  const { caller, ...rest } = input;
  return await run(host, (runner, uow) => runner.create(uow, caller, rest));
}

export async function hostGetIssue(host: IssuesHost, input: CallerInput & { readonly issueId: string }): Promise<IssueView> {
  return await run(host, (runner, uow) => runner.get(uow, input.caller, input.issueId));
}

export async function hostListIssues(host: IssuesHost, input: CallerInput & ListIssuesInput): Promise<IssueView[]> {
  const { caller, ...rest } = input;
  return [...(await run(host, (runner, uow) => runner.list(uow, caller, rest)))];
}

export async function hostUpdateIssue(host: IssuesHost, input: CallerInput & UpdateIssueInput & { readonly issueId: string }): Promise<IssueView> {
  const { caller, issueId, ...changes } = input;
  return await run(host, (runner, uow) => runner.update(uow, caller, issueId, changes));
}

export async function hostCommentIssue(host: IssuesHost, input: CallerInput & { readonly issueId: string; readonly text: string }): Promise<IssueEvent> {
  return await run(host, (runner, uow) => runner.comment(uow, input.caller, input.issueId, input.text));
}

export async function hostListIssueEvents(host: IssuesHost, input: CallerInput & { readonly issueId: string }): Promise<IssueEvent[]> {
  return [...(await run(host, (runner, uow) => runner.events(uow, input.caller, input.issueId)))];
}

export async function hostCreateMilestone(host: IssuesHost, { caller, ...input }: CallerInput & CreateMilestoneInput): Promise<Milestone> {
  return await run(host, (runner, uow) => runner.createMilestone(uow, caller, input));
}

export async function hostListMilestones(host: IssuesHost, { caller, projectId }: CallerInput & { projectId: string }): Promise<readonly MilestoneView[]> {
  return await run(host, (runner, uow) => runner.listMilestones(uow, caller, projectId));
}

export async function hostUpdateMilestone(host: IssuesHost, { caller, ...input }: CallerInput & UpdateMilestoneInput): Promise<Milestone> {
  return await run(host, (runner, uow) => runner.updateMilestone(uow, caller, input));
}
