import { Service } from "@agent-harness/kernel";
import type { Context, ITaskBoardService } from "@agent-harness/kernel";
import type { AiCaller } from "@agent-harness/core";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveTenant } from "@agent-harness/plugin-seams/Tenant";
import { reviewRequiredFor } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, IssueEvent, IssueLink, Milestone } from "@agent-harness/sessions";
import { IssueService } from "@agent-harness/sessions/services";
import type { IDelegateLifecycle as AssignmentLifecycle, IssueServiceOptions, CreateIssueInput, CreateMilestoneInput, IssueView, ListIssuesInput, MilestoneView, UpdateIssueInput, UpdateMilestoneInput } from "@agent-harness/sessions/services";
import { createTaskBoardAssignment } from "./Assignment";
import type { ITaskBoardAssignmentTracker } from "./Assignment";

export interface ITaskBoardServiceConfig {
  readonly tenant?: string;
  readonly tracker?: ITaskBoardAssignmentTracker;
}

export class TaskBoardService extends Service implements ITaskBoardService {
  private readonly tenantOverride: string | undefined;
  readonly assignment: AssignmentLifecycle;

  get delegation(): AssignmentLifecycle { return this.assignment; }

  constructor(ctx: Context, config: ITaskBoardServiceConfig = {}) {
    super(ctx, "taskBoard");
    this.tenantOverride = config.tenant;
    this.assignment = createTaskBoardAssignment(config.tracker);
  }

  private tenant(): string {
    return this.tenantOverride ?? liveTenant(this.ctx)();
  }

  forUnit(uow: ISessionUnitOfWork, options?: { readonly tenant?: string; readonly clock?: IssueServiceOptions["clock"] }): IssueService {
    return new IssueService({
      uow,
      access: liveAccess(this.ctx),
      tenant: options?.tenant ?? this.tenant(),
      ...(options?.clock === undefined ? {} : { clock: options.clock }),
    });
  }

  async create(uow: ISessionUnitOfWork, caller: AiCaller, input: CreateIssueInput): Promise<IssueView> {
    return await this.forUnit(uow).create(caller, input);
  }

  async get(uow: ISessionUnitOfWork, caller: AiCaller, issueId: string): Promise<IssueView> {
    return await this.forUnit(uow).get(caller, issueId);
  }

  async getByNumber(uow: ISessionUnitOfWork, caller: AiCaller, projectId: string, number: number): Promise<IssueView> {
    return await this.forUnit(uow).getByNumber(caller, projectId, number);
  }

  async list(uow: ISessionUnitOfWork, caller: AiCaller, input: ListIssuesInput): Promise<readonly IssueView[]> {
    return await this.forUnit(uow).list(caller, input);
  }

  async update(uow: ISessionUnitOfWork, caller: AiCaller, issueId: string, changes: UpdateIssueInput): Promise<IssueView> {
    return await this.forUnit(uow).update(caller, issueId, changes);
  }

  async comment(uow: ISessionUnitOfWork, caller: AiCaller, issueId: string, text: string): Promise<IssueEvent> {
    return await this.forUnit(uow).comment(caller, issueId, text);
  }

  async events(uow: ISessionUnitOfWork, caller: AiCaller, issueId: string): Promise<readonly IssueEvent[]> {
    return await this.forUnit(uow).events(caller, issueId);
  }

  async links(uow: ISessionUnitOfWork, caller: AiCaller, issueId: string): Promise<readonly IssueLink[]> {
    return await this.forUnit(uow).links(caller, issueId);
  }

  async createMilestone(uow: ISessionUnitOfWork, caller: AiCaller, input: CreateMilestoneInput): Promise<Milestone> {
    return await this.forUnit(uow).createMilestone(caller, input);
  }

  async listMilestones(uow: ISessionUnitOfWork, caller: AiCaller, projectId: string): Promise<readonly MilestoneView[]> {
    return await this.forUnit(uow).listMilestones(caller, projectId);
  }

  async updateMilestone(uow: ISessionUnitOfWork, caller: AiCaller, input: UpdateMilestoneInput): Promise<Milestone> {
    return await this.forUnit(uow).updateMilestone(caller, input);
  }

  async reviewRequired(uow: ISessionUnitOfWork, sessionId: string): Promise<boolean> {
    return await reviewRequiredFor(uow, sessionId);
  }
}
