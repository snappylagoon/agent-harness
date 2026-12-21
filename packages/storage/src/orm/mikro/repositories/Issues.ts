
import { LabelTargetKind, newId, IssueEventKind } from "@agent-harness/core";
import { EventType, type EventTypeName } from "@agent-harness/event-bus";
import type { Issue, IssueEvent, IssueFilter, IssueLabel, IssueLink, Milestone, IIssueRepository } from "@agent-harness/sessions";
import { IssueEntity, IssueEventEntity, IssueLabelEntity, IssueLinkEntity, MilestoneEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { LabelEntity, LabelAssignmentEntity, LabelCategoryEntity } from "../EntitiesLabels";
import type { Label, LabelAssignment } from "@agent-harness/sessions";
import { MikroLabelRepository } from "./Labels";
import { emitEvent } from "./Emit";

export const ISSUE_EVENT_TYPES = {
  [IssueEventKind.Created]: EventType.IssueCreated,
  [IssueEventKind.Commented]: EventType.IssueCommented,
  [IssueEventKind.Assigned]: EventType.IssueAssigned,
  [IssueEventKind.StateChanged]: EventType.IssueUpdated,
  [IssueEventKind.Reopened]: EventType.IssueUpdated,
  [IssueEventKind.Updated]: EventType.IssueUpdated,
  [IssueEventKind.Labeled]: EventType.IssueUpdated,
  [IssueEventKind.Unlabeled]: EventType.IssueUpdated,
  [IssueEventKind.Linked]: EventType.IssueUpdated,
} as const satisfies Record<IssueEventKind, EventTypeName>;

export class MikroIssueRepository implements IIssueRepository {
  constructor(private readonly unit: MikroUnit) {}

  async create(issue: Issue): Promise<void> {
    const rows = await this.unit.rows<Issue>(IssueEntity, { tenant: issue.tenant, projectId: issue.projectId });
    issue.number = rows.reduce((top, row) => Math.max(top, row.number), 0) + 1;
    await this.unit.insert(IssueEntity, issue);
  }

  async get(tenant: string, id: string): Promise<Issue | null> {
    return await this.unit.one<Issue>(IssueEntity, { tenant, id });
  }

  async getByNumber(tenant: string, projectId: string, number: number): Promise<Issue | null> {
    return await this.unit.one<Issue>(IssueEntity, { tenant, projectId, number });
  }

  async list(tenant: string, filter: IssueFilter): Promise<readonly Issue[]> {
    const where: Record<string, unknown> = { tenant };
    if (filter.projectId !== undefined) where.projectId = filter.projectId;
    if (filter.sessionId !== undefined) where.sessionId = filter.sessionId;
    if (filter.number !== undefined) where.number = filter.number;
    if (filter.milestoneId !== undefined) where.milestoneId = filter.milestoneId;
    if (filter.state !== undefined) where.state = filter.state;
    if (filter.assignee !== undefined) {
      where.assigneeKind = filter.assignee.kind;
      where.assigneeRef = filter.assignee.ref;
    }
    let rows = await this.unit.rows<Issue>(IssueEntity, where);
    if (filter.label !== undefined) {
      const labelled = new Set((await this.listLabelsOf(rows.map(row => row.id))).filter(row => row.label === filter.label).map(row => row.issueId));
      rows = rows.filter((row) => labelled.has(row.id));
    }
    rows.sort((a, b) => a.position - b.position || a.number - b.number || a.id.localeCompare(b.id));
    const from = filter.offset ?? 0;
    return filter.limit === undefined ? rows.slice(from) : rows.slice(from, from + filter.limit);
  }

  async update(issue: Issue, expectedUpdatedAt: Date): Promise<boolean> {
    const { id, tenant, ...data } = issue;
    return (await this.unit.race(IssueEntity, { id, tenant, updatedAt: expectedUpdatedAt }, data)) > 0;
  }

  async setLabels(issueId: string, names: readonly string[]): Promise<void> {
    const issue = await this.unit.one<Issue>(IssueEntity, { id: issueId });
    if (issue === null) return;
    const scope = { tenant: issue.tenant, projectId: issue.projectId, ownerId: "" };
    const repository = new MikroLabelRepository(this.unit);
    const labelIds: string[] = [];
    for (const name of new Set(names)) {
      let label = await this.unit.one<Label>(LabelEntity, { ...scope, name });
      if (label === null) {
        label = { ...scope, id: newId(), name, color: null, categoryId: null };
        await repository.create(label);
      }
      labelIds.push(label.id);
    }
    await repository.setAssignments(scope, LabelTargetKind.Issue, issueId, labelIds);
  }

  async listLabels(issueId: string): Promise<readonly string[]> {
    return (await this.listLabelsOf([issueId])).map(row => row.label).sort();
  }

  async listLabelsOf(issueIds: readonly string[]): Promise<readonly IssueLabel[]> {
    if (issueIds.length === 0) return [];
    const assignments = await this.unit.rows<LabelAssignment>(LabelAssignmentEntity, { targetKind: LabelTargetKind.Issue, targetId: { $in: [...issueIds] } });
    if (assignments.length === 0) return [];
    const labels = new Map((await this.unit.rows<Label>(LabelEntity, { id: { $in: assignments.map(row => row.labelId) } })).map(label => [label.id, label.name]));
    return assignments.flatMap(row => labels.has(row.labelId) ? [{ issueId: row.targetId, label: labels.get(row.labelId)! }] : []);
  }

  async addLink(link: IssueLink): Promise<boolean> {
    const { issueId, role, sessionId, turnId } = link;
    if ((await this.unit.count(IssueLinkEntity, { issueId, role, sessionId, turnId })) > 0) return false;
    await this.unit.insert(IssueLinkEntity, link);
    return true;
  }

  async listLinks(issueId: string): Promise<readonly IssueLink[]> {
    return await this.unit.rows<IssueLink>(IssueLinkEntity, { issueId }, { orderBy: { createdAt: "asc" } });
  }

  async listLinksOf(issueIds: readonly string[]): Promise<readonly IssueLink[]> {
    return issueIds.length === 0 ? [] : await this.unit.rows<IssueLink>(IssueLinkEntity, { issueId: { $in: [...issueIds] } }, { orderBy: { createdAt: "asc" } });
  }

  async appendEvent(event: IssueEvent): Promise<void> {
    event.seq = (await this.unit.count(IssueEventEntity, { issueId: event.issueId })) + 1;
    await this.unit.insert(IssueEventEntity, event);
    await this.publish(event);
  }

  private async publish(event: IssueEvent): Promise<void> {
    const issue = await this.unit.one<Issue>(IssueEntity, { id: event.issueId });
    if (issue === null) return;
    const type = ISSUE_EVENT_TYPES[event.kind as IssueEventKind];
    const data: Record<string, unknown> = { issue_id: issue.id, project_id: issue.projectId, number: issue.number, issue_event_seq: event.seq, kind: event.kind };
    if (type === EventType.IssueAssigned) {
      const to = (event.data as { to?: { kind?: string; ref?: string } | null }).to ?? null;
      data["assignee_kind"] = to?.kind ?? null;
      data["assignee_ref"] = to?.ref ?? null;
    } else if (type === EventType.IssueUpdated) {
      data["change"] = event.kind;
    }
    await emitEvent(this.unit, type, issue.id, data, { tenant: issue.tenant, actor: { id: event.actorRef, kind: event.actorKind } });
  }

  async listEvents(issueId: string): Promise<readonly IssueEvent[]> {
    return await this.unit.rows<IssueEvent>(IssueEventEntity, { issueId }, { orderBy: { seq: "asc" } });
  }

  async getMilestone(tenant: string, projectId: string, id: string): Promise<Milestone | null> {
    return await this.unit.one<Milestone>(MilestoneEntity, { tenant, projectId, id });
  }

  async listMilestones(tenant: string, projectId: string): Promise<readonly Milestone[]> {
    return await this.unit.rows<Milestone>(MilestoneEntity, { tenant, projectId }, { orderBy: { createdAt: "asc", id: "asc" } });
  }

  async createMilestone(milestone: Milestone, actorId: string): Promise<void> {
    await this.unit.insert(MilestoneEntity, milestone);
    await this.publishMilestone(milestone, actorId);
  }

  async updateMilestone(milestone: Milestone, expectedUpdatedAt: Date, actorId: string): Promise<boolean> {
    const { id, tenant, projectId, title, state, updatedAt } = milestone;
    if ((await this.unit.race(MilestoneEntity, { id, tenant, projectId, updatedAt: expectedUpdatedAt }, { title, state, updatedAt })) === 0) return false;
    await this.publishMilestone(milestone, actorId);
    return true;
  }

  private async publishMilestone(milestone: Milestone, actorId: string): Promise<void> {
    await emitEvent(this.unit, EventType.IssueMilestoneChanged, milestone.id, {
      project_id: milestone.projectId,
      milestone_id: milestone.id,
    }, { tenant: milestone.tenant, actor: { id: actorId, kind: "person" } });
  }

  async removeByProject(tenant: string, projectId: string): Promise<void> {
    const ids = (await this.unit.rows<Issue>(IssueEntity, { tenant, projectId })).map((row) => row.id);
    if (ids.length > 0) {
      await this.unit.delete(IssueLabelEntity, { issueId: { $in: ids } });
      await this.unit.delete(IssueLinkEntity, { issueId: { $in: ids } });
      await this.unit.delete(IssueEventEntity, { issueId: { $in: ids } });
    }
    await this.unit.delete(LabelAssignmentEntity, { tenant, projectId });
    await this.unit.delete(LabelEntity, { tenant, projectId });
    await this.unit.delete(LabelCategoryEntity, { tenant, projectId });
    await this.unit.delete(IssueEntity, { tenant, projectId });
    await this.unit.delete(MilestoneEntity, { tenant, projectId });
  }
}
