/** `MikroIssueRepository`: the issues port over MikroORM. */

import type { Issue, IssueEvent, IssueFilter, IssueLabel, IIssueRepository } from "@agent-harness/sessions";
import { IssueEntity, IssueEventEntity, IssueLabelEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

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

  async appendEvent(event: IssueEvent): Promise<void> {
    event.seq = (await this.unit.count(IssueEventEntity, { issueId: event.issueId })) + 1;
    await this.unit.insert(IssueEventEntity, event);
  }

  async listEvents(issueId: string): Promise<readonly IssueEvent[]> {
    return await this.unit.rows<IssueEvent>(IssueEventEntity, { issueId }, { orderBy: { seq: "asc" } });
  }

  async removeByProject(tenant: string, projectId: string): Promise<void> {
    const ids = (await this.unit.rows<Issue>(IssueEntity, { tenant, projectId })).map((row) => row.id);
    if (ids.length > 0) {
      await this.unit.delete(IssueLabelEntity, { issueId: { $in: ids } });
      await this.unit.delete(IssueEventEntity, { issueId: { $in: ids } });
    }
    await this.unit.delete(IssueEntity, { tenant, projectId });
  }
}
