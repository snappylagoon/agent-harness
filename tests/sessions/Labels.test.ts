import { describe, expect, test } from "bun:test";
import { AiErrorCode, LabelTargetKind, ProjectRole, type AiCaller } from "@agent-harness/core";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { newProject, newProjectPerson } from "@agent-harness/sessions";
import { LabelService, IssueService } from "@agent-harness/sessions/services";
import { fresh } from "../db/support";

const ann: AiCaller = { id: "ann", name: null, kind: "user" };
const bob: AiCaller = { id: "bob", name: null, kind: "user" };
const eve: AiCaller = { id: "eve", name: null, kind: "user" };
const personal = { caller: ann };
async function world() {
  const { uow, clock } = fresh();
  const options = { uow, clock, tenant: "default", access: new OwnerOnly("default") };
  const labels = new LabelService(options);
  const issues = new IssueService(options);
  const project = newProject({ tenant: "default", name: "P", slug: "p", ownerId: ann.id, rootPath: "/p" });
  await uow.projects.create(project);
  await uow.projectPeople.add(newProjectPerson({ projectId: project.id, person: bob.id, role: ProjectRole.Viewer }));
  return { uow, labels, issues, project, options };
}

describe("reusable labels", () => {
  test("a label can only join a category in its scope", async () => {
    const { labels, project } = await world();
    const { category } = await labels.createCategory({ ...personal, name: "Workflow" });
    await expect(labels.create({ caller: ann, projectId: project.id, name: "Review", categoryId: category.id })).rejects.toMatchObject({ code: AiErrorCode.LabelNotFound });
    await expect(labels.create({ caller: bob, name: "Review", categoryId: category.id })).rejects.toMatchObject({ code: AiErrorCode.LabelNotFound });
  });

  test.each([LabelTargetKind.Prompt, LabelTargetKind.Skill, LabelTargetKind.Tool, LabelTargetKind.Agent, LabelTargetKind.Plugin])("personal %s assignment survives a rename, deletion removes it", async targetKind => {
    const { labels } = await world();
    const { label } = await labels.create({ ...personal, name: " Favourite ", color: "#AABBCC" });
    await labels.setAssignments({ ...personal, targetKind, targetId: "catalogue/item", labelIds: [label.id, label.id] });
    const renamed = await labels.update({ ...personal, labelId: label.id, name: "Useful", color: null });
    expect(renamed.label).toEqual({ id: label.id, name: "useful", color: null });
    expect((await labels.listAssignments({ ...personal, targetKind })).items).toEqual([{ targetId: "catalogue/item", labelId: label.id }]);
    await labels.delete({ ...personal, labelId: label.id });
    expect((await labels.listAssignments({ ...personal, targetKind })).items).toEqual([]);
  });

  test("personal labels and assignments are isolated by tenant and caller", async () => {
    const { labels, options } = await world();
    const { label } = await labels.create({ ...personal, name: "private" });
    await labels.setAssignments({ ...personal, targetKind: LabelTargetKind.Agent, targetId: "agent", labelIds: [label.id] });
    const otherTenant = new LabelService({ ...options, tenant: "other" });
    for (const [service, caller] of [[labels, bob], [otherTenant, ann]] as const) {
      expect((await service.list({ caller })).items).toEqual([]);
      expect((await service.listAssignments({ caller, targetKind: LabelTargetKind.Agent })).items).toEqual([]);
      await expect(service.update({ caller, labelId: label.id, name: "stolen" })).rejects.toMatchObject({ code: AiErrorCode.LabelNotFound });
      await expect(service.setAssignments({ caller, targetKind: LabelTargetKind.Agent, targetId: "agent", labelIds: [label.id] })).rejects.toMatchObject({ code: AiErrorCode.InvalidInput });
    }
  });

  test.each(["", " ", "x".repeat(51)])("invalid name %j leaves the catalogue unchanged", async name => {
    const { labels } = await world();
    await expect(labels.create({ ...personal, name })).rejects.toBeDefined();
    expect((await labels.list(personal)).items).toEqual([]);
  });

  test("normalized duplicates and invalid colors are refused", async () => {
    const { labels } = await world();
    await labels.create({ ...personal, name: "one" });
    await expect(labels.create({ ...personal, name: " ONE " })).rejects.toMatchObject({ code: AiErrorCode.LabelConflict });
    await expect(labels.create({ ...personal, name: "two", color: "red" })).rejects.toMatchObject({ code: AiErrorCode.InvalidInput });
  });

  test("assignment replacement validates the entire set before changing it", async () => {
    const { labels } = await world();
    const { label } = await labels.create({ ...personal, name: "one" });
    const target = { ...personal, targetKind: LabelTargetKind.Skill, targetId: "skill" };
    await labels.setAssignments({ ...target, labelIds: [label.id] });
    await expect(labels.setAssignments({ ...target, labelIds: [label.id, "missing"] })).rejects.toMatchObject({ code: AiErrorCode.InvalidInput });
    expect((await labels.listAssignments(target)).items).toEqual([{ targetId: "skill", labelId: label.id }]);
    await labels.setAssignments({ ...target, labelIds: [] });
    expect((await labels.listAssignments(target)).items).toEqual([]);
  });

  test("project viewers can read but only administrators can change labels", async () => {
    const { labels, project } = await world();
    const input = { projectId: project.id, name: "project" };
    const { label } = await labels.create({ ...input, caller: ann });
    expect((await labels.list({ projectId: project.id, caller: bob })).items).toEqual([label]);
    await expect(labels.create({ ...input, caller: bob })).rejects.toMatchObject({ code: AiErrorCode.ProjectForbidden });
    await expect(labels.list({ projectId: project.id, caller: eve })).rejects.toMatchObject({ code: AiErrorCode.ProjectNotFound });
  });

  test("issue names and ID assignments share a catalogue while preserving the issue API", async () => {
    const { labels, issues, project } = await world();
    const scope = { caller: ann, projectId: project.id };
    const { issue } = await issues.create(ann, { projectId: project.id, title: "A", labels: ["Bug"] });
    const { items } = await labels.list(scope);
    expect(items.map(label => label.name)).toEqual(["bug"]);
    const label = items[0]!;
    expect((await labels.listAssignments({ ...scope, targetKind: LabelTargetKind.Issue })).items).toEqual([{ targetId: issue.id, labelId: label.id }]);
    await labels.update({ ...scope, labelId: label.id, name: "defect" });
    expect((await issues.get(ann, issue.id)).labels).toEqual(["defect"]);
    expect((await issues.list(ann, { projectId: project.id, label: "defect" })).map(row => row.issue.id)).toEqual([issue.id]);
    await labels.setAssignments({ ...scope, targetKind: LabelTargetKind.Issue, targetId: issue.id, labelIds: [] });
    expect((await issues.get(ann, issue.id)).labels).toEqual([]);
    expect((await issues.events(ann, issue.id)).at(-1)?.kind).toBe("unlabeled");
  });

  test("issue target and label must belong to the requested project", async () => {
    const { labels, issues, project, uow } = await world();
    const second = newProject({ tenant: "default", name: "Q", slug: "q", ownerId: ann.id, rootPath: "/q" });
    await uow.projects.create(second);
    const { issue } = await issues.create(ann, { projectId: project.id, title: "A" });
    await expect(labels.setAssignments({ caller: ann, targetKind: LabelTargetKind.Issue, targetId: issue.id, labelIds: [] })).rejects.toMatchObject({ code: AiErrorCode.InvalidInput });
    const other = await labels.create({ caller: ann, name: "personal" });
    await expect(labels.setAssignments({ caller: ann, projectId: project.id, targetKind: LabelTargetKind.Issue, targetId: issue.id, labelIds: [other.label.id] })).rejects.toMatchObject({ code: AiErrorCode.InvalidInput });
    await expect(labels.setAssignments({ caller: ann, projectId: second.id, targetKind: LabelTargetKind.Issue, targetId: issue.id, labelIds: [] })).rejects.toMatchObject({ code: AiErrorCode.IssueNotFound });
  });

  test("the explicit project removal cascade removes labels and assignments but preserves personal labels", async () => {
    const { labels, issues, project, uow } = await world();
    await labels.create({ ...personal, name: "personal" });
    await issues.create(ann, { projectId: project.id, title: "A", labels: ["bug"] });
    await labels.create({ caller: ann, projectId: project.id, name: "unused" });
    await labels.createCategory({ caller: ann, projectId: project.id, name: "workflow" });
    await uow.projects.remove("default", project.id);
    const scope = { tenant: "default", projectId: project.id, ownerId: "" };
    expect(await uow.labels.list(scope)).toEqual([]);
    expect(await uow.labels.listCategories(scope)).toEqual([]);
    expect(await uow.labels.listAssignments(scope, LabelTargetKind.Issue)).toEqual([]);
    expect((await labels.list(personal)).items.map(label => label.name)).toEqual(["personal"]);
  });
});
