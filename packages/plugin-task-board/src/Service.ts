import { Service } from "@agent-harness/kernel";
import type { Context, ITaskBoardService } from "@agent-harness/kernel";
import type { AiCaller } from "@agent-harness/core";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveTenant } from "@agent-harness/plugin-seams/Tenant";
import { reviewRequiredFor } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, IssueEvent, IssueLink } from "@agent-harness/sessions";
import { IssueService } from "@agent-harness/sessions/services";
import type { CreateIssueInput, IDelegateLifecycle, IssueServiceOptions, IssueView, ListIssuesInput, UpdateIssueInput } from "@agent-harness/sessions/services";
import { createTaskBoardDelegation } from "./Delegation";
import type { ITaskBoardDelegationTracker } from "./Delegation";

export interface ITaskBoardServiceConfig {
  /** Tenant override; omitted uses the live `tenant` seam. */
  readonly tenant?: string;
  /** Optional active-run lease tracker for deferred disposal. */
  readonly tracker?: ITaskBoardDelegationTracker;
}

/**
 * Cordis `taskBoard` service owned by `@agent-harness/plugin-task-board`.
 * Runs `IssueService` against the caller's unit of work so transactional mutations and outbox events stay atomic.
 */
export class TaskBoardService extends Service implements ITaskBoardService {
  private readonly tenantOverride: string | undefined;
  readonly delegation: IDelegateLifecycle;

  constructor(ctx: Context, config: ITaskBoardServiceConfig = {}) {
    super(ctx, "taskBoard");
    this.tenantOverride = config.tenant;
    this.delegation = createTaskBoardDelegation(config.tracker);
  }

  private tenant(): string {
    return this.tenantOverride ?? liveTenant(this.ctx)();
  }

  /** Build an `IssueService` bound to `uow` and the plugin's live access/tenant seams. */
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

  async reviewRequired(uow: ISessionUnitOfWork, sessionId: string): Promise<boolean> {
    return await reviewRequiredFor(uow, sessionId);
  }
}
