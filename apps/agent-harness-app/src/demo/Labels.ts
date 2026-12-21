import type { MethodParams, MethodResult } from "@agent-harness/client-sdk";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { EventType } from "@agent-harness/event-bus";
import { LabelTargetKind } from "@agent-harness/protocol/Labels";
import type { DemoContext } from "./Context";
import type { DemoIssues } from "./Issues";
import type { DemoProjects } from "./Projects";

type Label = MethodResult<"labels.list">["items"][number];
type Category = NonNullable<MethodResult<"labels.list">["categories"]>[number];
type Issue = MethodResult<"issues.get">;
type Assignment = MethodResult<"labels.assignments.list">["items"][number] & { targetKind: LabelTargetKind };
type Scope = { projectId?: string };

export function createLabels(context: DemoContext, issues: DemoIssues, projects: DemoProjects): Script {
  const scopes = new Map<string, { labels: Label[]; categories: Category[]; assignments: Assignment[] }>();
  const projectIssues = (projectId: string): Issue[] => (issues.script["issues.list"] as (params: { projectId: string }) => { items: Issue[] })({ projectId }).items;
  const setIssue = (issue: Issue, names: string[]) => (issues.script["issues.update"] as (params: { issueId: string; labels: string[] }) => unknown)({ issueId: issue.id, labels: names });
  const scopeOf = ({ projectId }: Scope) => {
    if (projectId !== undefined) (projects.script["projects.get"] as (params: { projectId: string }) => unknown)({ projectId });
    const key = projectId ?? "";
    let scope = scopes.get(key);
    if (scope === undefined) { scope = { labels: [], categories: [], assignments: [] }; scopes.set(key, scope); }
    if (projectId !== undefined) {
      scope.assignments = scope.assignments.filter((one) => one.targetKind !== LabelTargetKind.Issue);
      for (const issue of projectIssues(projectId)) for (const name of issue.labels) {
        let label = scope.labels.find((one) => one.name === name);
        if (label === undefined) { label = { id: context.nextId("label"), name, color: null }; scope.labels.push(label); }
        scope.assignments.push({ targetKind: LabelTargetKind.Issue, targetId: issue.id, labelId: label.id });
      }
    }
    return scope;
  };
  const nameOf = (name: string) => {
    const trimmed = name.trim().toLowerCase();
    if (trimmed === "" || trimmed.length > 50) throw fail(AiErrorCode.InvalidInput, "Label names need 1 to 50 characters.");
    return trimmed;
  };
  const find = (scope: ReturnType<typeof scopeOf>, id: string) => {
    const label = scope.labels.find((one) => one.id === id);
    if (label === undefined) throw fail(AiErrorCode.LabelNotFound, "Label not found.");
    return label;
  };
  const changed = (scope: Scope) => context.publish?.(EventType.LabelsChanged, null, { project_id: scope.projectId ?? null });
  const findCategory = (scope: ReturnType<typeof scopeOf>, id: string) => {
    const category = scope.categories.find((one) => one.id === id);
    if (category === undefined) throw fail(AiErrorCode.LabelNotFound, "Label category not found.");
    return category;
  };
  const categoryName = (scope: ReturnType<typeof scopeOf>, value: string, except?: string) => {
    const name = nameOf(value);
    if (scope.categories.some((one) => one.name === name && one.id !== except)) throw fail(AiErrorCode.LabelConflict, "A category with that name already exists.");
    return name;
  };
  return {
    "labels.list": (params) => {
      const { labels, categories } = scopeOf(params as Scope);
      return { items: labels.map((one) => ({ ...one })), ...(categories.length === 0 ? {} : { categories: categories.map((one) => ({ ...one })).sort((a, b) => a.name.localeCompare(b.name)) }) };
    },
    "labels.categories.create": (params) => {
      const p = params as MethodParams<"labels.categories.create">;
      const scope = scopeOf(p);
      const category = { id: context.nextId("label-category"), name: categoryName(scope, p.name) };
      scope.categories.push(category); changed(p);
      return { category: { ...category } };
    },
    "labels.categories.rename": (params) => {
      const p = params as MethodParams<"labels.categories.rename">;
      const scope = scopeOf(p);
      const category = findCategory(scope, p.categoryId);
      category.name = categoryName(scope, p.name, category.id);
      changed(p); return { category: { ...category } };
    },
    "labels.categories.delete": (params) => {
      const p = params as MethodParams<"labels.categories.delete">;
      const scope = scopeOf(p);
      findCategory(scope, p.categoryId);
      scope.categories = scope.categories.filter((one) => one.id !== p.categoryId);
      for (const label of scope.labels) if (label.categoryId === p.categoryId) delete label.categoryId;
      changed(p); return { ok: true };
    },
    "labels.create": (params) => {
      const p = params as MethodParams<"labels.create">;
      const scope = scopeOf(p);
      const name = nameOf(p.name);
      if (scope.labels.some((one) => one.name === name)) throw fail(AiErrorCode.InvalidInput, "A label with that name already exists.");
      const categoryId = p.categoryId == null ? undefined : findCategory(scope, p.categoryId).id;
      const label = { id: context.nextId("label"), name, color: p.color ?? null, ...(categoryId === undefined ? {} : { categoryId }) };
      scope.labels.push(label); changed(p);
      return { label: { ...label } };
    },
    "labels.update": (params) => {
      const p = params as MethodParams<"labels.update">;
      const scope = scopeOf(p);
      const label = find(scope, p.labelId);
      const name = p.name === undefined ? label.name : nameOf(p.name);
      if (scope.labels.some((one) => one.id !== label.id && one.name === name)) throw fail(AiErrorCode.InvalidInput, "A label with that name already exists.");
      const old = label.name;
      if (p.categoryId === null) delete label.categoryId;
      else if (p.categoryId !== undefined) label.categoryId = findCategory(scope, p.categoryId).id;
      label.name = name; if (p.color !== undefined) label.color = p.color;
      if (p.projectId !== undefined && old !== name) for (const issue of projectIssues(p.projectId)) if (issue.labels.includes(old)) setIssue(issue, issue.labels.map((one) => one === old ? name : one));
      changed(p); return { label: { ...label } };
    },
    "labels.delete": (params) => {
      const p = params as MethodParams<"labels.delete">;
      const scope = scopeOf(p);
      const label = find(scope, p.labelId);
      scope.labels = scope.labels.filter((one) => one.id !== label.id);
      scope.assignments = scope.assignments.filter((one) => one.labelId !== label.id);
      if (p.projectId !== undefined) for (const issue of projectIssues(p.projectId)) if (issue.labels.includes(label.name)) setIssue(issue, issue.labels.filter((one) => one !== label.name));
      changed(p); return { ok: true };
    },
    "labels.assignments.list": (params) => {
      const p = params as MethodParams<"labels.assignments.list">;
      return { items: scopeOf(p).assignments.filter((one) => one.targetKind === p.targetKind).map(({ targetId, labelId }) => ({ targetId, labelId })) };
    },
    "labels.assignments.set": (params) => {
      const p = params as MethodParams<"labels.assignments.set">;
      const scope = scopeOf(p);
      if (p.labelIds.length > 20) throw fail(AiErrorCode.InvalidInput, "At most 20 labels can be assigned.");
      const ids = [...new Set(p.labelIds)];
      const labels = ids.map((id) => find(scope, id));
      if (p.targetKind === LabelTargetKind.Issue) {
        const issue = p.projectId === undefined ? undefined : projectIssues(p.projectId).find((one) => one.id === p.targetId);
        if (issue === undefined) throw fail(AiErrorCode.InvalidInput, "The task must belong to this project.");
        setIssue(issue, labels.map((one) => one.name));
      } else if (p.projectId !== undefined) throw fail(AiErrorCode.InvalidInput, "Catalogue labels use personal scope.");
      scope.assignments = [...scope.assignments.filter((one) => one.targetKind !== p.targetKind || one.targetId !== p.targetId), ...ids.map((labelId) => ({ targetKind: p.targetKind, targetId: p.targetId, labelId }))];
      changed(p); return { ok: true };
    },
  };
}
