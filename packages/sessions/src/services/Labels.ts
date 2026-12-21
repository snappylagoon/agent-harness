import { AiErrorCode, ISSUE_LIMITS, LabelTargetKind, LABEL_TARGET_KINDS, newId, type AiCaller } from "@agent-harness/core";
import { ProjectAction, projectAllowed, withProjectPeople, type IAccessPolicy } from "../Access";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import type { Label, LabelCategory, LabelScope } from "../records/Label";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";
import { IssueService } from "./Issues";

export type LabelContext = { readonly caller: AiCaller; readonly projectId?: string };
export type LabelView = Pick<Label, "id" | "name" | "color"> & { readonly categoryId?: string };
export type LabelCreateInput = LabelContext & { readonly name: string; readonly color?: string | null; readonly categoryId?: string | null };
export type LabelUpdateInput = LabelContext & { readonly labelId: string; readonly name?: string; readonly color?: string | null; readonly categoryId?: string | null };
export type LabelCategoryIdentity = LabelContext & { readonly categoryId: string };
export type LabelCategoryCreateInput = LabelContext & { readonly name: string };
export type LabelCategoryRenameInput = LabelCategoryIdentity & { readonly name: string };
type CategoryView = Pick<LabelCategory, "id" | "name">;
export type LabelAssignmentsInput = LabelContext & { readonly targetKind: LabelTargetKind };
export type LabelAssignmentsSetInput = LabelAssignmentsInput & { readonly targetId: string; readonly labelIds: readonly string[] };
export type LabelServiceOptions = { readonly uow: ISessionUnitOfWork; readonly tenant: string; readonly access: IAccessPolicy };

const view = ({ id, name, color, categoryId }: Label): LabelView => ({ id, name, color, ...(categoryId == null ? {} : { categoryId }) });
const categoryView = ({ id, name }: LabelCategory): CategoryView => ({ id, name });
const invalid = (message: string): never => { throw new SessionRefused(AiErrorCode.InvalidInput, message); };

// Transitions: absent --create--> present --update--> present --delete--> absent.
// Labels and categories share one scope. Moving a label preserves its assignment
// edges, and deleting a category moves its labels back to Uncategorized.
export class LabelService {
  constructor(private readonly options: LabelServiceOptions) {}

  async list(input: LabelContext): Promise<{ items: LabelView[]; categories?: CategoryView[] }> {
    const scope = await this.scope(input, ProjectAction.View);
    const categories = (await this.options.uow.labels.listCategories(scope)).map(categoryView);
    return { items: (await this.options.uow.labels.list(scope)).map(view), ...(categories.length === 0 ? {} : { categories }) };
  }

  async create(input: LabelCreateInput): Promise<{ label: LabelView }> {
    const scope = await this.scope(input, ProjectAction.Admin);
    const name = this.name(input.name);
    const color = this.color(input.color ?? null);
    await this.unique(scope, name);
    const categoryId = input.categoryId ?? null;
    if (categoryId !== null) await this.category(scope, categoryId);
    const label: Label = { ...scope, id: newId(), name, color, categoryId };
    await this.options.uow.labels.create(label);
    return { label: view(label) };
  }

  async update(input: LabelUpdateInput): Promise<{ label: LabelView }> {
    const scope = await this.scope(input, ProjectAction.Admin);
    const label = await this.find(scope, input.labelId);
    const name = input.name === undefined ? label.name : this.name(input.name);
    const color = input.color === undefined ? label.color : this.color(input.color);
    await this.unique(scope, name, label.id);
    const categoryId = input.categoryId === undefined ? label.categoryId : input.categoryId;
    if (input.categoryId != null) await this.category(scope, input.categoryId);
    const updated = { ...label, name, color, categoryId };
    await this.options.uow.labels.update(updated);
    return { label: view(updated) };
  }

  async delete(input: LabelContext & { readonly labelId: string }): Promise<{ ok: true }> {
    const scope = await this.scope(input, ProjectAction.Admin);
    await this.find(scope, input.labelId);
    await this.options.uow.labels.delete(scope, input.labelId);
    return { ok: true };
  }

  async createCategory(input: LabelCategoryCreateInput): Promise<{ category: CategoryView }> {
    const scope = await this.scope(input, ProjectAction.Admin);
    const category = { ...scope, id: newId(), name: this.name(input.name) };
    await this.options.uow.labels.createCategory(category);
    return { category: categoryView(category) };
  }

  async renameCategory(input: LabelCategoryRenameInput): Promise<{ category: CategoryView }> {
    const scope = await this.scope(input, ProjectAction.Admin);
    const category = { ...await this.category(scope, input.categoryId), name: this.name(input.name) };
    await this.options.uow.labels.renameCategory(category);
    return { category: categoryView(category) };
  }

  async deleteCategory(input: LabelCategoryIdentity): Promise<{ ok: true }> {
    const scope = await this.scope(input, ProjectAction.Admin);
    await this.category(scope, input.categoryId);
    await this.options.uow.labels.deleteCategory(scope, input.categoryId);
    return { ok: true };
  }

  private async category(scope: LabelScope, id: string): Promise<LabelCategory> {
    const found = (await this.options.uow.labels.listCategories(scope)).find((one) => one.id === id);
    if (found === undefined) throw new SessionNotFound(AiErrorCode.LabelNotFound, "no label category in this scope");
    return found;
  }

  async listAssignments(input: LabelAssignmentsInput): Promise<{ items: { targetId: string; labelId: string }[] }> {
    const scope = await this.scope(input, ProjectAction.View);
    this.kind(input.targetKind, scope);
    return { items: (await this.options.uow.labels.listAssignments(scope, input.targetKind)).map(({ targetId, labelId }) => ({ targetId, labelId })) };
  }

  async setAssignments(input: LabelAssignmentsSetInput): Promise<{ ok: true }> {
    const scope = await this.scope(input, ProjectAction.Admin);
    this.kind(input.targetKind, scope);
    if (input.targetId.trim() === "" || input.targetId.length > 500) invalid("a target ID must contain 1 to 500 characters");
    const ids = [...new Set(input.labelIds)];
    if (ids.length > ISSUE_LIMITS.labelsPerIssue) invalid("a target holds at most 20 labels");
    const labels = await this.options.uow.labels.list(scope);
    if (ids.some(id => !labels.some(label => label.id === id))) invalid("every label must belong to this scope");
    if (input.targetKind === LabelTargetKind.Issue) {
      const issue = await this.options.uow.issues.get(scope.tenant, input.targetId);
      if (issue === null || issue.projectId !== scope.projectId) throw new SessionNotFound(AiErrorCode.IssueNotFound, "no issue in this project");
      // Reuse the board's event log, optimistic write and transactional notifications.
      await new IssueService(this.options).update(input.caller, issue.id, { labels: labels.filter(label => ids.includes(label.id)).map(label => label.name) });
    } else {
      await this.options.uow.labels.setAssignments(scope, input.targetKind, input.targetId, ids);
    }
    return { ok: true };
  }

  private kind(kind: LabelTargetKind, scope: LabelScope): void {
    if (!LABEL_TARGET_KINDS.includes(kind)) invalid("unknown label target kind");
    if (kind === LabelTargetKind.Issue && scope.projectId === "") invalid("issue labels need a project");
    if (kind !== LabelTargetKind.Issue && scope.projectId !== "") invalid("catalogue labels are personal");
  }

  private name(raw: string): string {
    const name = raw.trim().toLowerCase();
    if (name.length === 0 || name.length > ISSUE_LIMITS.label) invalid(`a label name must contain 1 to ${ISSUE_LIMITS.label} characters`);
    return name;
  }

  private color(color: string | null): string | null {
    if (color !== null && !/^#[0-9a-f]{6}$/i.test(color)) invalid("color must be a six digit hex color or null");
    return color?.toLowerCase() ?? null;
  }

  private async unique(scope: LabelScope, name: string, except?: string): Promise<void> {
    if ((await this.options.uow.labels.list(scope)).some(label => label.name === name && label.id !== except)) throw new SessionConflict(AiErrorCode.LabelConflict, "a label with this name already exists");
  }

  private async find(scope: LabelScope, labelId: string): Promise<Label> {
    const label = (await this.options.uow.labels.list(scope)).find(label => label.id === labelId);
    if (label === undefined) throw new SessionNotFound(AiErrorCode.LabelNotFound, "no label in this scope");
    return label;
  }

  private async scope(input: LabelContext, action: ProjectAction): Promise<LabelScope> {
    const { uow, tenant, access } = this.options;
    if (input.projectId === undefined) return { tenant, ownerId: input.caller.id, projectId: "" };
    const project = await uow.projects.get(tenant, input.projectId);
    const people = project === null ? [] : await uow.projectPeople.list(project.id);
    const policy = withProjectPeople(access, people, tenant);
    if (project === null || !projectAllowed(policy, input.caller, project, ProjectAction.View)) throw new SessionNotFound(AiErrorCode.ProjectNotFound, "no project");
    if (!projectAllowed(policy, input.caller, project, action)) throw new SessionForbidden(AiErrorCode.ProjectForbidden, "you may not change project labels");
    return { tenant, ownerId: "", projectId: project.id };
  }
}
