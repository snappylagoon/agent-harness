/** `MikroIssueRepository`: the issues port over MikroORM. */

import { IssueEventKind } from "@agent-harness/core";
import { EventType, type EventTypeName } from "@agent-harness/event-bus";
import type { Issue, IssueEvent, IssueFilter, IssueLabel, IssueLink, IIssueRepository } from "@agent-harness/sessions";
import { IssueEntity, IssueEventEntity, IssueLabelEntity, IssueLinkEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";

/** The bus type of each issue log kind: the log is finer than the bus, so six kinds are one `issue.updated` (docs/ISSUES.md). */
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
    if (filter.state !== undefined) where.state = filter.state;
    if (filter.assignee !== undefined) {
      where.assigneeKind = filter.assignee.kind;
      where.assigneeRef = filter.assignee.ref;
    }
    let rows = await this.unit.rows<Issue>(IssueEntity, where);
    if (filter.label !== undefined) {
      const labelled = new Set((await this.unit.rows<IssueLabel>(IssueLabelEntity, { label: filter.label })).map((row) => row.issueId));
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

  async setLabels(issueId: string, labels: readonly string[]): Promise<void> {
    await this.unit.delete(IssueLabelEntity, { issueId });
    for (const label of new Set(labels)) {
      await this.unit.insert(IssueLabelEntity, { issueId, label });
    }
  }

  async listLabels(issueId: string): Promise<readonly string[]> {
    const rows = await this.unit.rows<IssueLabel>(IssueLabelEntity, { issueId });
    return rows.map((row) => row.label).sort();
  }

  async listLabelsOf(issueIds: readonly string[]): Promise<readonly IssueLabel[]> {
    return issueIds.length === 0 ? [] : await this.unit.rows<IssueLabel>(IssueLabelEntity, { issueId: { $in: [...issueIds] } });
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

  /** The bus event of a log row, in the writer's unit: ids and small state only, never the title, body or comment. */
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

  async removeByProject(tenant: string, projectId: string): Promise<void> {
    const ids = (await this.unit.rows<Issue>(IssueEntity, { tenant, projectId })).map((row) => row.id);
    if (ids.length > 0) {
      await this.unit.delete(IssueLabelEntity, { issueId: { $in: ids } });
      await this.unit.delete(IssueLinkEntity, { issueId: { $in: ids } });
      await this.unit.delete(IssueEventEntity, { issueId: { $in: ids } });
    }
    await this.unit.delete(IssueEntity, { tenant, projectId });
  }
}
