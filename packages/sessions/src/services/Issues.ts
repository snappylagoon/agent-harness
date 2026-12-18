/**
 * The issues service (docs/specs/PROJECT_WORKSPACE_PLAN.md, 3.5): the task board of a project and of each chat.
 *
 * `IssueService` makes, reads and changes issues. An issue belongs to a project; one made for a chat (`sessionId`) takes the
 * project the chat is bound to and shows on that chat's board. A chat's board is the issues with its `session_id`, the project
 * board is the issues with the project's id. Access is the project's, as in `ProjectService`: viewing needs `View`, every write
 * needs `Admin` (the owner and an editor; a viewer only reads). Issue text is untrusted, so every text is trimmed and capped.
 *
 * Every change appends to the log (`issue_events`). A write is a compare-and-set on `updatedAt` (`issue_conflict`), and a state
 * change must be in `ISSUE_TRANSITIONS` (`issue_transition_invalid`). Each method uses the repositories of the unit of work and
 * never commits: the unit is the caller's.
 */

import {
  AiErrorCode,
  ISSUE_LIMITS,
  IssueActorKind,
  IssueEventKind,
  IssueLinkRole,
  IssueState,
  issueTransitionAllowed,
  systemClock,
} from "@agent-harness/core";
import type { AiCaller, Clock, IssueCloseReason } from "@agent-harness/core";

import { ProjectAction, projectAllowed, withProjectPeople } from "../Access";
import type { IAccessPolicy } from "../Access";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import { newIssue, newIssueEvent, newIssueLink } from "../records";
import type { Issue, IssueEvent, IssueLink, Project } from "../records";
import type { IssueFilter } from "../repositories/Issues";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";
import { ReviewEventKind, reviewStep } from "./ReviewRun";

export type IssueServiceOptions = {
  readonly uow: ISessionUnitOfWork;
  readonly access: IAccessPolicy;
  /** The tenant the service serves. */
  readonly tenant: string;
  readonly clock?: Clock;
  /**
   * Whether a task of this project, on this chat's board (null: no chat), must be closed by a review run: an agent closing an `in_review`
   * task is then refused (`issue_review_required`). Default: never. The host wires it to the session setting `delegation.review` being `reviewer`.
   */
  readonly reviewRequired?: (projectId: string, sessionId: string | null) => Promise<boolean> | boolean;
};

/** A person or an agent: an assignee, or the author of a change. */
export type IssueActor = { readonly kind: IssueActorKind; readonly ref: string };

/** An issue with its labels (sorted) and its links to turns, oldest first (an old issue has none). */
export type IssueView = { readonly issue: Issue; readonly labels: readonly string[]; readonly links: readonly IssueLink[] };

/** A link to write: the turn (and job) that made, picked up or reviewed the issue. */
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
  /** The project; with `sessionId` it must be the project the chat is bound to (omitted: that one). */
  readonly projectId?: string;
  /** The chat whose board the issue is on. */
  readonly sessionId?: string;
  readonly parentId?: string;
  readonly assignee?: IssueActor;
  readonly labels?: readonly string[];
  readonly position?: number;
  readonly externalRef?: string;
  /** The author when it is not the caller as a person (an agent acting for them). */
  readonly actor?: IssueActor;
};

export type UpdateIssueInput = {
  readonly title?: string;
  readonly body?: string;
  readonly state?: IssueState;
  /** Required exactly when the issue is `closed` after the change; a reopen clears it. */
  readonly closeReason?: IssueCloseReason;
  /** An actor to assign; null removes the assignee. */
  readonly assignee?: IssueActor | null;
  /** The whole label set after the change. */
  readonly labels?: readonly string[];
  readonly position?: number;
  /** The `updatedAt` the caller read; another write since then gives `issue_conflict`. Omitted: the stored one. */
  readonly expectedUpdatedAt?: Date;
  readonly actor?: IssueActor;
  /** True only on the `issue_review` tool path: the review run may close an `in_review` task. */
  readonly reviewRun?: boolean;
};

export type ListIssuesInput = Omit<IssueFilter, "projectId" | "sessionId"> & {
  readonly projectId?: string;
  /** A chat: its board (the project is the chat's, `projectId` may be left out). */
  readonly sessionId?: string;
};

/** A text trimmed and checked against its cap; empty is refused when `required`. */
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

/** The label set: trimmed, lower case, empty ones dropped, duplicates merged, each and the count capped. */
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

  /** Make an issue, `open`, with its `created` event. The caller needs to change the project. */
  async create(caller: AiCaller, input: CreateIssueInput): Promise<IssueView> {
    const title = cleanText(input.title, "title", ISSUE_LIMITS.title, true);
    const body = cleanText(input.body ?? "", "body", ISSUE_LIMITS.body, false);
    const labels = cleanLabels(input.labels ?? []);
    const projectId = await this.projectOf(input.projectId, input.sessionId);
    await this.load(caller, projectId, ProjectAction.Admin);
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

  /** The issue of a project by its number. */
  async getByNumber(caller: AiCaller, projectId: string, number: number): Promise<IssueView> {
    await this.load(caller, projectId, ProjectAction.View);
    const issue = await this.issues.getByNumber(this.options.tenant, projectId, number);
    if (issue === null) {
      throw new SessionNotFound(AiErrorCode.IssueNotFound, `no issue #${number} in the project`);
    }
    return { issue, labels: await this.issues.listLabels(issue.id), links: await this.issues.listLinks(issue.id) };
  }

  /** A board: a project's issues, or only a chat's (`sessionId`, a subset of the project's). Needs a project or a chat. */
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

  /** Change an issue; each change is logged. Compare-and-set on `updatedAt`. */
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
    // the setting is read only when everything else already says refuse
    const probe = reviewStep(
      { issueState: issue.state, rounds: 0 },
      { kind: ReviewEventKind.CloseRequest, to: state, byAgent: input.actor?.kind === IssueActorKind.Agent, reviewRun: input.reviewRun === true, settingReviewer: true },
    ).decision;
    if (probe.kind === ReviewEventKind.CloseRequest && probe.refused && (await this.options.reviewRequired?.(issue.projectId, issue.sessionId)) === true) {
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
      next.body = cleanText(input.body, "body", ISSUE_LIMITS.body, false);
      fields.push("body");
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

  /** Add a comment to the log of an issue (capped). The caller needs to change the project. */
  async comment(caller: AiCaller, id: string, text: string, actor?: IssueActor): Promise<IssueEvent> {
    const issue = await this.find(caller, id, ProjectAction.Admin);
    const body = cleanText(text, "comment", ISSUE_LIMITS.comment, true);
    return await this.log(issue, actor ?? this.actorOf(caller), IssueEventKind.Commented, { text: body });
  }

  /**
   * Link the issue to a turn. Idempotent on `(issue, role, session, turn)`: only a new link appends a `linked` log event (and so
   * one `issue.updated` on the bus, which carries no session id). True when a link was written.
   */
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

  /** The links of an issue, oldest first. */
  async links(caller: AiCaller, id: string): Promise<readonly IssueLink[]> {
    const issue = await this.find(caller, id, ProjectAction.View);
    return await this.issues.listLinks(issue.id);
  }

  /** The log of an issue, oldest first. */
  async events(caller: AiCaller, id: string): Promise<readonly IssueEvent[]> {
    const issue = await this.find(caller, id, ProjectAction.View);
    return await this.issues.listEvents(issue.id);
  }

  // ---- internals ----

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

  /** The project of a request: the given one, or the one the chat is bound to; they must agree. */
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

  /** The issue, when its project allows `action`: one the caller may not even view is not found. */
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
