import { UniqueConstraintViolationException } from "@mikro-orm/core";
import { AiErrorCode, LabelTargetKind, newId } from "@agent-harness/core";
import { SessionConflict, SessionNotFound } from "@agent-harness/sessions/services";
import { EventType } from "@agent-harness/event-bus";
import type { ILabelRepository, Label, LabelAssignment, LabelCategory, LabelScope, Issue, IssueLabel } from "@agent-harness/sessions";
import { LabelEntity, LabelAssignmentEntity, LabelCategoryEntity } from "../EntitiesLabels";
import { IssueEntity, IssueLabelEntity } from "../EntitiesIssues";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";
import { busy } from "../Begin";

async function labelWrite<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof UniqueConstraintViolationException || busy(error)) {
      throw new SessionConflict(AiErrorCode.LabelConflict, "labels changed concurrently; refresh and retry");
    }
    throw error;
  }
}

/** Run in the schema upgrade transaction; removing legacy rows makes retries idempotent. */
export async function migrateIssueLabels(unit: MikroUnit): Promise<void> {
  const legacy = await unit.rows<IssueLabel>(IssueLabelEntity, {});
  if (legacy.length === 0) return;
  const issues = new Map((await unit.rows<Issue>(IssueEntity, {})).map(issue => [issue.id, issue]));
  for (const row of legacy) {
    const issue = issues.get(row.issueId);
    if (issue === undefined) continue;
    const scope = { tenant: issue.tenant, projectId: issue.projectId, ownerId: "" };
    let label = await unit.one<Label>(LabelEntity, { ...scope, name: row.label });
    if (label === null) {
      label = { ...scope, id: newId(), name: row.label, color: null, categoryId: null };
      await unit.insert(LabelEntity, label);
    }
    const assignment = { ...scope, targetKind: LabelTargetKind.Issue, targetId: issue.id, labelId: label.id };
    if (await unit.count(LabelAssignmentEntity, assignment) === 0) await unit.insert(LabelAssignmentEntity, assignment);
  }
  await unit.delete(IssueLabelEntity, {});
}

export class MikroLabelRepository implements ILabelRepository {
  constructor(private readonly unit: MikroUnit) {}

  async list(scope: LabelScope): Promise<readonly Label[]> {
    return await this.unit.rows<Label>(LabelEntity, scope, { orderBy: { name: "asc", id: "asc" } });
  }

  async create(label: Label): Promise<void> {
    if (label.categoryId !== null) await this.lockCategory(label, label.categoryId);
    await labelWrite(() => this.unit.insert(LabelEntity, label));
    await this.publish(label, label.id);
  }

  async update(label: Label): Promise<void> {
    const { id, tenant, projectId, ownerId, name, color, categoryId } = label;
    if (categoryId !== null) await this.lockCategory({ tenant, projectId, ownerId }, categoryId);
    await labelWrite(() => this.unit.update(LabelEntity, { id, tenant, projectId, ownerId }, { name, color, categoryId }));
    await this.publish(label, id);
  }

  async delete(scope: LabelScope, labelId: string): Promise<void> {
    await this.unit.delete(LabelAssignmentEntity, { ...scope, labelId });
    await this.unit.delete(LabelEntity, { ...scope, id: labelId });
    await this.publish(scope, labelId);
  }

  async listAssignments(scope: LabelScope, targetKind: LabelTargetKind): Promise<readonly LabelAssignment[]> {
    return await this.unit.rows<LabelAssignment>(LabelAssignmentEntity, { ...scope, targetKind }, { orderBy: { targetId: "asc", labelId: "asc" } });
  }

  async listCategories(scope: LabelScope): Promise<readonly LabelCategory[]> {
    return await this.unit.rows<LabelCategory>(LabelCategoryEntity, scope, { orderBy: { name: "asc", id: "asc" } });
  }

  async createCategory(category: LabelCategory): Promise<void> {
    await labelWrite(() => this.unit.insert(LabelCategoryEntity, category));
    await this.publish(category, category.id);
  }

  async renameCategory(category: LabelCategory): Promise<void> {
    const { id, tenant, projectId, ownerId, name } = category;
    await this.lockCategory({ tenant, projectId, ownerId }, id);
    await labelWrite(() => this.unit.update(LabelCategoryEntity, { id, tenant, projectId, ownerId }, { name }));
    await this.publish(category, id);
  }

  async deleteCategory(scope: LabelScope, categoryId: string): Promise<void> {
    await this.lockCategory(scope, categoryId);
    await labelWrite(async () => {
      await this.unit.update(LabelEntity, { ...scope, categoryId }, { categoryId: null });
      await this.unit.delete(LabelCategoryEntity, { ...scope, id: categoryId });
    });
    await this.publish(scope, categoryId);
  }

  private async lockCategory({ tenant, projectId, ownerId }: LabelScope, id: string): Promise<void> {
    const category = await this.unit.one<LabelCategory>(LabelCategoryEntity, { tenant, projectId, ownerId, id }, "update");
    if (category === null) throw new SessionNotFound(AiErrorCode.LabelNotFound, "no label category in this scope");
  }

  async setAssignments(scope: LabelScope, targetKind: LabelTargetKind, targetId: string, labelIds: readonly string[]): Promise<void> {
    await this.unit.delete(LabelAssignmentEntity, { ...scope, targetKind, targetId });
    for (const labelId of new Set(labelIds)) await labelWrite(() => this.unit.insert(LabelAssignmentEntity, { ...scope, targetKind, targetId, labelId }));
    await this.publish(scope, targetId, targetKind);
  }

  private async publish(scope: LabelScope, subject: string, targetKind?: LabelTargetKind): Promise<void> {
    await emitEvent(this.unit, EventType.LabelsChanged, subject, {
      project_id: scope.projectId || null,
      ...(targetKind === undefined ? {} : { target_kind: targetKind }),
    }, { tenant: scope.tenant, ...(scope.ownerId === "" ? {} : { ownerId: scope.ownerId }) });
  }
}
