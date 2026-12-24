
import {
  AiErrorCode,
  ISSUE_LIMITS,
  IssueCloseReason,
  type MilestoneState,
  IssueActorKind,
  IssueEventKind,
  IssueLinkRole,
  IssueState,
  issueTransitionAllowed,
  systemClock,
} from "@agent-harness/core";
import type { AiCaller, Clock } from "@agent-harness/core";

import { ProjectAction, projectAllowed, withProjectPeople } from "../Access";
import type { IAccessPolicy } from "../Access";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import { newIssue, newIssueEvent, newIssueLink, newMilestone } from "../records";
import type { Issue, IssueEvent, IssueLink, Milestone, Project } from "../records";
import type { IssueFilter } from "../repositories/Issues";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";
import { ReviewEventKind, reviewStep } from "./ReviewRun";

export type IssueServiceOptions = {
  readonly uow: ISessionUnitOfWork;
  readonly access: IAccessPolicy;
  readonly tenant: string;
  readonly clock?: Clock;
  /** Asks with the unit this service already holds: opening a second unit here waits for the lease this one holds (a 15 s deadlock). */
  readonly reviewRequired?: (projectId: string, sessionId: string | null, uow: ISessionUnitOfWork) => Promise<boolean> | boolean;
};

export type IssueActor = { readonly kind: IssueActorKind; readonly ref: string };

export type IssueView = { readonly issue: Issue; readonly labels: readonly string[]; readonly links: readonly IssueLink[] };

export type IssueLinkInput = {
  readonly role: IssueLinkRole;
  readonly sessionId: string;
  readonly turnId: string;
  readonly jobId?: string | null;
  readonly agentRef?: string | null;
};

export type CreateIssueInput = {
  readonly title: string;
  readonly body?: string;
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly parentId?: string;
  readonly milestoneId?: string;
  readonly assignee?: IssueActor;
  readonly labels?: readonly string[];
  readonly position?: number;
  readonly externalRef?: string;
  readonly actor?: IssueActor;
};

/** Patch fields where `null` clears the value and `undefined` leaves it. */
export type IssueClearable = {
  readonly assignee?: IssueActor | null;
  readonly milestoneId?: string | null;
};

export type UpdateIssueInput = IssueClearable & {
  readonly title?: string;
  readonly body?: string;
  readonly state?: IssueState;
  readonly closeReason?: IssueCloseReason;
  readonly labels?: readonly string[];
  readonly position?: number;
  readonly expectedUpdatedAt?: Date;
  readonly actor?: IssueActor;
  readonly reviewRun?: boolean;
};

export type ListIssuesInput = Omit<IssueFilter, "projectId" | "sessionId"> & {
  readonly projectId?: string;
  readonly sessionId?: string;
};

export type MilestoneView = Milestone & { readonly total: number; readonly completed: number };
export type CreateMilestoneInput = { readonly projectId: string; readonly title: string };
export type UpdateMilestoneInput = {
  readonly projectId: string;
  readonly milestoneId: string;
  readonly title?: string;
  readonly state?: MilestoneState;
  readonly expectedUpdatedAt: Date;
};

function issueBody(body: string): string {
  if (body.length > ISSUE_LIMITS.body) {
    throw new SessionRefused(AiErrorCode.IssueInvalid, "the body exceeds the maximum length of " + ISSUE_LIMITS.body + " characters");
  }
  return body;
}

function cleanText(value: string, field: string, cap: number, required: boolean): string {
  const text = value.trim();
  if (required && text === "") {
    throw new SessionRefused(AiErrorCode.IssueInvalid, `an issue needs a ${field}`);
  }
  if (text.length > cap) {
    throw new SessionRefused(AiErrorCode.IssueInvalid, `the ${field} is over ${cap} characters`);
  }
  return text;
}

export function cleanLabels(labels: readonly string[]): string[] {
  const set = new Set<string>();
  for (const raw of labels) {
    const label = cleanText(raw, "label", ISSUE_LIMITS.label, false).toLowerCase();
    if (label !== "") {
      set.add(label);
    }
  }
  if (set.size > ISSUE_LIMITS.labelsPerIssue) {
    throw new SessionRefused(AiErrorCode.IssueInvalid, `an issue holds at most ${ISSUE_LIMITS.labelsPerIssue} labels`);
  }
  return [...set].sort();
}

export class IssueService {
  private readonly clock: Clock;

  constructor(private readonly options: IssueServiceOptions) {
    this.clock = options.clock ?? systemClock;
  }

  private get issues() {
    return this.options.uow.issues;
  }

  async create(caller: AiCaller, input: CreateIssueInput): Promise<IssueView> {
    const title = cleanText(input.title, "title", ISSUE_LIMITS.title, true);
    const body = issueBody(input.body ?? "");
    const labels = cleanLabels(input.labels ?? []);
    const projectId = await this.projectOf(input.projectId, input.sessionId);
    await this.load(caller, projectId, ProjectAction.Admin);
    if (input.milestoneId !== undefined) await this.requireMilestone(projectId, input.milestoneId);
    if (input.parentId !== undefined) {
      const parent = await this.issues.get(this.options.tenant, input.parentId);
      if (parent === null || parent.projectId !== projectId) {
        throw new SessionRefused(AiErrorCode.IssueInvalid, `the parent issue '${input.parentId}' is not in this project`);
      }
    }
    const actor = input.actor ?? this.actorOf(caller);
    const now = this.clock.now();
    const issue = newIssue({
      tenant: this.options.tenant,
      projectId,
      sessionId: input.sessionId ?? null,
      parentId: input.parentId ?? null,
      milestoneId: input.milestoneId ?? null,
      title,
      body,
      assigneeKind: input.assignee?.kind ?? null,
      assigneeRef: input.assignee === undefined ? null : this.assigneeRef(input.assignee),
      createdByKind: actor.kind,
      createdByRef: actor.ref,
      externalRef: input.externalRef ?? null,
      position: input.position ?? 0,
      createdAt: now,
      updatedAt: now,
    });
    await this.issues.create(issue);
    await this.issues.setLabels(issue.id, labels);
    await this.log(issue, actor, IssueEventKind.Created, { title });
    return { issue, labels, links: [] };
  }

  async get(caller: AiCaller, id: string): Promise<IssueView> {
    const issue = await this.find(caller, id, ProjectAction.View);
    return { issue, labels: await this.issues.listLabels(issue.id), links: await this.issues.listLinks(issue.id) };
  }

  async getByNumber(caller: AiCaller, projectId: string, number: number): Promise<IssueView> {
    await this.load(caller, projectId, ProjectAction.View);
    const issue = await this.issues.getByNumber(this.options.tenant, projectId, number);
    if (issue === null) {
      throw new SessionNotFound(AiErrorCode.IssueNotFound, `no issue #${number} in the project`);
    }
    return { issue, labels: await this.issues.listLabels(issue.id), links: await this.issues.listLinks(issue.id) };
  }

  async list(caller: AiCaller, input: ListIssuesInput): Promise<readonly IssueView[]> {
    const projectId = await this.projectOf(input.projectId, input.sessionId);
    await this.load(caller, projectId, ProjectAction.View);
    const limit = Math.min(Math.max(input.limit ?? ISSUE_LIMITS.defaultPageSize, 1), ISSUE_LIMITS.maxPageSize);
    const rows = await this.issues.list(this.options.tenant, { ...input, projectId, limit });
    const labels = await this.issues.listLabelsOf(rows.map((row) => row.id));
    const links = await this.issues.listLinksOf(rows.map((row) => row.id));
    return rows.map((issue) => ({
      issue,
      labels: labels.filter((row) => row.issueId === issue.id).map((row) => row.label).sort(),
      links: links.filter((row) => row.issueId === issue.id),
    }));
  }

  async update(caller: AiCaller, id: string, input: UpdateIssueInput): Promise<IssueView> {
    const issue = await this.find(caller, id, ProjectAction.Admin);
    const actor = input.actor ?? this.actorOf(caller);
    const expected = input.expectedUpdatedAt ?? issue.updatedAt;
    const before = await this.issues.listLabels(issue.id);
    const next: Issue = { ...issue };
    const events: [IssueEventKind, Record<string, unknown>][] = [];

    const state = input.state ?? issue.state;
    if (input.state !== undefined && input.state !== issue.state) {
      if (!issueTransitionAllowed(issue.state, input.state)) {
        throw new SessionConflict(AiErrorCode.IssueTransitionInvalid, `an issue cannot go from ${issue.state} to ${input.state}`);
      }
    }
    const probe = reviewStep(
      { issueState: issue.state, rounds: 0 },
      { kind: ReviewEventKind.CloseRequest, to: state, byAgent: input.actor?.kind === IssueActorKind.Agent, reviewRun: input.reviewRun === true, settingReviewer: true },
    ).decision;
    if (probe.kind === ReviewEventKind.CloseRequest && probe.refused && (await this.options.reviewRequired?.(issue.projectId, issue.sessionId, this.options.uow)) === true) {
      throw new SessionRefused(AiErrorCode.IssueReviewRequired, "a review run must close this task: ask the reviewer");
    }
    if (state === IssueState.Closed) {
      const reason = input.closeReason ?? issue.closeReason;
      if (reason === null || reason === undefined) {
        throw new SessionRefused(AiErrorCode.IssueInvalid, "closing an issue needs a close reason");
      }
      next.closeReason = reason;
    } else {
      if (input.closeReason !== undefined) {
        throw new SessionRefused(AiErrorCode.IssueInvalid, "a close reason goes only with the closed state");
      }
      next.closeReason = null;
    }
    const now = this.stamp(issue.updatedAt);
    if (state !== issue.state) {
      next.state = state;
      next.closedAt = state === IssueState.Closed ? now : null;
      events.push(
        issue.state === IssueState.Closed
          ? [IssueEventKind.Reopened, { from: issue.state, to: state }]
          : [IssueEventKind.StateChanged, { from: issue.state, to: state, closeReason: next.closeReason }],
      );
    } else if (next.closeReason !== issue.closeReason) {
      events.push([IssueEventKind.Updated, { fields: ["close_reason"] }]);
    }

    const fields: string[] = [];
    if (input.title !== undefined) {
      next.title = cleanText(input.title, "title", ISSUE_LIMITS.title, true);
      fields.push("title");
    }
    if (input.body !== undefined) {
      next.body = issueBody(input.body);
      fields.push("body");
    }
    if (input.milestoneId !== undefined && input.milestoneId !== issue.milestoneId) {
      if (input.milestoneId !== null) await this.requireMilestone(issue.projectId, input.milestoneId);
      next.milestoneId = input.milestoneId;
      fields.push("milestone_id");
    }
    if (input.position !== undefined) {
      next.position = input.position;
      fields.push("position");
    }
    if (fields.length > 0) {
      events.push([IssueEventKind.Updated, { fields }]);
    }
    if (input.assignee !== undefined) {
      next.assigneeKind = input.assignee === null ? null : input.assignee.kind;
      next.assigneeRef = input.assignee === null ? null : this.assigneeRef(input.assignee);
      if (next.assigneeKind !== issue.assigneeKind || next.assigneeRef !== issue.assigneeRef) {
        events.push([
          IssueEventKind.Assigned,
          { from: issue.assigneeRef === null ? null : { kind: issue.assigneeKind, ref: issue.assigneeRef }, to: next.assigneeRef === null ? null : { kind: next.assigneeKind, ref: next.assigneeRef } },
        ]);
      }
    }
    const labels = input.labels === undefined ? before : cleanLabels(input.labels);
    for (const label of labels.filter((one) => !before.includes(one))) {
      events.push([IssueEventKind.Labeled, { label }]);
    }
    for (const label of before.filter((one) => !labels.includes(one))) {
      events.push([IssueEventKind.Unlabeled, { label }]);
    }

    if (events.length === 0) {
      return { issue, labels, links: await this.issues.listLinks(issue.id) };
    }
    next.updatedAt = now;
    if (!(await this.issues.update(next, expected))) {
      throw new SessionConflict(AiErrorCode.IssueConflict, `issue #${issue.number} changed since it was read: read it again`);
    }
    if (input.labels !== undefined) {
      await this.issues.setLabels(issue.id, labels);
    }
    for (const [kind, data] of events) {
      await this.log(next, actor, kind, data);
    }
    return { issue: next, labels, links: await this.issues.listLinks(issue.id) };
  }

  async createMilestone(caller: AiCaller, input: CreateMilestoneInput): Promise<Milestone> {
    await this.load(caller, input.projectId, ProjectAction.Admin);
    const title = cleanText(input.title, "milestone title", ISSUE_LIMITS.title, true);
    const now = this.clock.now();
    const milestone = newMilestone({ tenant: this.options.tenant, projectId: input.projectId, title, createdAt: now, updatedAt: now });
    await this.issues.createMilestone(milestone, caller.id);
    return milestone;
  }

  async listMilestones(caller: AiCaller, projectId: string): Promise<readonly MilestoneView[]> {
    await this.load(caller, projectId, ProjectAction.View);
    const milestones = await this.issues.listMilestones(this.options.tenant, projectId);
    if (milestones.length === 0) return [];
    const views = new Map(milestones.map((milestone) => [milestone.id, { ...milestone, total: 0, completed: 0 }]));
    for (const issue of await this.issues.list(this.options.tenant, { projectId })) {
      const milestone = issue.milestoneId === null ? undefined : views.get(issue.milestoneId);
      if (milestone === undefined) continue;
      milestone.total += 1;
      if (issue.state === IssueState.Closed && issue.closeReason === IssueCloseReason.Completed) milestone.completed += 1;
    }
    return [...views.values()];
  }

  async updateMilestone(caller: AiCaller, input: UpdateMilestoneInput): Promise<Milestone> {
    await this.load(caller, input.projectId, ProjectAction.Admin);
    const milestone = await this.requireMilestone(input.projectId, input.milestoneId);
    const conflict = () => new SessionConflict(AiErrorCode.IssueConflict, "the milestone changed since it was read: read it again");
    if (input.expectedUpdatedAt.getTime() !== milestone.updatedAt.getTime()) throw conflict();
    const title = input.title === undefined ? milestone.title : cleanText(input.title, "milestone title", ISSUE_LIMITS.title, true);
    const state = input.state ?? milestone.state;
    if (title === milestone.title && state === milestone.state) return milestone;
    const updated = { ...milestone, title, state, updatedAt: this.stamp(milestone.updatedAt) };
    if (!(await this.issues.updateMilestone(updated, input.expectedUpdatedAt, caller.id))) throw conflict();
    return updated;
  }

  private async requireMilestone(projectId: string, id: string): Promise<Milestone> {
    const milestone = await this.issues.getMilestone(this.options.tenant, projectId, id);
    if (milestone === null) throw new SessionRefused(AiErrorCode.IssueInvalid, "the milestone is not in this project");
    return milestone;
  }

  async comment(caller: AiCaller, id: string, text: string, actor?: IssueActor): Promise<IssueEvent> {
    const issue = await this.find(caller, id, ProjectAction.Admin);
    const body = cleanText(text, "comment", ISSUE_LIMITS.comment, true);
    return await this.log(issue, actor ?? this.actorOf(caller), IssueEventKind.Commented, { text: body });
  }

  async link(caller: AiCaller, id: string, link: IssueLinkInput, actor?: IssueActor): Promise<boolean> {
    const issue = await this.find(caller, id, ProjectAction.Admin);
    const row = newIssueLink({
      issueId: issue.id,
      role: link.role,
      sessionId: link.sessionId,
      turnId: link.turnId,
      jobId: link.jobId ?? null,
      agentRef: link.agentRef ?? null,
      createdAt: this.clock.now(),
    });
    if (!(await this.issues.addLink(row))) return false;
    await this.log(issue, actor ?? this.actorOf(caller), IssueEventKind.Linked, {
      role: row.role,
      session_id: row.sessionId,
      turn_id: row.turnId,
      job_id: row.jobId,
      agent_ref: row.agentRef,
    });
    return true;
  }

  async links(caller: AiCaller, id: string): Promise<readonly IssueLink[]> {
    const issue = await this.find(caller, id, ProjectAction.View);
    return await this.issues.listLinks(issue.id);
  }

  async events(caller: AiCaller, id: string): Promise<readonly IssueEvent[]> {
    const issue = await this.find(caller, id, ProjectAction.View);
    return await this.issues.listEvents(issue.id);
  }


  private actorOf(caller: AiCaller): IssueActor {
    return { kind: IssueActorKind.Person, ref: caller.id };
  }

  private assigneeRef(actor: IssueActor): string {
    return cleanText(actor.ref, "assignee", ISSUE_LIMITS.title, true);
  }

  private async log(issue: Issue, actor: IssueActor, kind: IssueEventKind, data: Record<string, unknown>): Promise<IssueEvent> {
    const event = newIssueEvent({ issueId: issue.id, kind, actorKind: actor.kind, actorRef: actor.ref, data, createdAt: this.clock.now() });
    await this.issues.appendEvent(event);
    return event;
  }

  private async projectOf(projectId: string | undefined, sessionId: string | undefined): Promise<string> {
    if (sessionId !== undefined) {
      const binding = await this.options.uow.sessionProjects.get(sessionId);
      if (binding === null) {
        throw new SessionRefused(AiErrorCode.IssueInvalid, `session '${sessionId}' has no project`);
      }
      if (projectId !== undefined && projectId !== binding.projectId) {
        throw new SessionRefused(AiErrorCode.IssueInvalid, `session '${sessionId}' works in another project`);
      }
      return binding.projectId;
    }
    if (projectId === undefined) {
      throw new SessionRefused(AiErrorCode.IssueInvalid, "an issue needs a project or a session");
    }
    return projectId;
  }

  private async find(caller: AiCaller, id: string, action: ProjectAction): Promise<Issue> {
    const issue = await this.issues.get(this.options.tenant, id);
    if (issue === null) {
      throw new SessionNotFound(AiErrorCode.IssueNotFound, `no issue '${id}'`);
    }
    try {
      await this.load(caller, issue.projectId, action);
    } catch (error) {
      if (error instanceof SessionNotFound) {
        throw new SessionNotFound(AiErrorCode.IssueNotFound, `no issue '${id}'`);
      }
      throw error;
    }
    return issue;
  }

  private async load(caller: AiCaller, projectId: string, action: ProjectAction): Promise<Project> {
    const project = await this.options.uow.projects.get(this.options.tenant, projectId);
    if (project === null || !(await this.allowed(caller, project, ProjectAction.View))) {
      throw new SessionNotFound(AiErrorCode.ProjectNotFound, `no project '${projectId}'`);
    }
    if (action === ProjectAction.Admin && !(await this.allowed(caller, project, ProjectAction.Admin))) {
      throw new SessionForbidden(AiErrorCode.ProjectForbidden, `you may not change project '${project.slug}'`);
    }
    return project;
  }

  private async allowed(caller: AiCaller, project: Project, action: ProjectAction): Promise<boolean> {
    const people = await this.options.uow.projectPeople.list(project.id);
    return projectAllowed(withProjectPeople(this.options.access, people, this.options.tenant), caller, project, action);
  }

  private stamp(previous: Date): Date {
    const now = this.clock.now();
    return now.getTime() > previous.getTime() ? now : new Date(previous.getTime() + 1);
  }
}
