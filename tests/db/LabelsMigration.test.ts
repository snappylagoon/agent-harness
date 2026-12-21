import { expect, test } from "bun:test";
import { AiErrorCode, LabelTargetKind } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { newIssue } from "@agent-harness/sessions";
import { openStorage } from "@agent-harness/storage/Storage";
import type { MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";
import { IssueLabelEntity } from "@agent-harness/storage/orm/mikro/EntitiesIssues";
import { EventLogEntity } from "@agent-harness/storage/orm/mikro/EntitiesEvents";

test("upgrading a catalogue without categories keeps labels and assignments", async () => {
  const storage = await openStorage("libsql::memory:");
  try {
    await storage.createSchema();
    const scope = { tenant: "default", projectId: "", ownerId: "ann" };
    const label = { ...scope, id: "existing", name: "review", color: null, categoryId: null };
    const write = await storage.unitOfWork();
    await write.labels.create(label);
    await write.labels.setAssignments(scope, LabelTargetKind.Skill, "skill", [label.id]);
    await write.commit();

    const connection = (storage as MikroStorage).mikro.em.getConnection();
    await connection.execute("alter table labels drop column category_id");
    await connection.execute("drop table label_categories");
    await storage.createSchema();

    const read = await storage.unitOfWork();
    expect(await read.labels.list(scope)).toEqual([label]);
    expect(await read.labels.listCategories(scope)).toEqual([]);
    expect(await read.labels.listAssignments(scope, LabelTargetKind.Skill)).toMatchObject([{ targetId: "skill", labelId: label.id }]);
    await read.commit();
  } finally {
    await storage.close();
  }
});

test("schema upgrade migrates legacy names once, sharing labels only within a project and tenant", async () => {
  const storage = await openStorage("libsql::memory:");
  try {
    await storage.createSchema();
    const unit = await storage.unitOfWork();
    const inputs = [["default", "p"], ["default", "p"], ["default", "q"], ["other", "p"]] as const;
    const issues = [];
    for (const [tenant, projectId] of inputs) {
      const issue = newIssue({ tenant, projectId, title: "legacy", createdByKind: "person", createdByRef: "ann" });
      await unit.issues.create(issue);
      issues.push(issue);
    }
    await unit.commit();
    const orm = (storage as MikroStorage).mikro;
    for (const issue of issues) await orm.em.insert(IssueLabelEntity, { issueId: issue.id, label: "bug" });
    await storage.createSchema();
    const read = await storage.unitOfWork();
    const scope = { tenant: "default", projectId: "p", ownerId: "" };
    const labels = await read.labels.list(scope);
    expect(labels).toHaveLength(1);
    expect((await read.labels.listAssignments(scope, LabelTargetKind.Issue)).map(row => row.targetId).sort()).toEqual(issues.slice(0, 2).map(row => row.id).sort());
    const ids = new Set([labels[0]!.id]);
    for (const [tenant, projectId] of inputs.slice(2)) ids.add((await read.labels.list({ tenant, projectId, ownerId: "" }))[0]!.id);
    expect(ids.size).toBe(3);
    expect(await read.issues.listLabels(issues[0]!.id)).toEqual(["bug"]);
    await read.commit();
    await storage.createSchema();
    const again = await storage.unitOfWork();
    expect((await again.labels.list(scope)).map(label => label.id)).toEqual([labels[0]!.id]);
    await again.commit();
    expect(await orm.em.fork().count(IssueLabelEntity, {})).toBe(0);
  } finally {
    await storage.close();
  }
});

test("label categories, labels and their bus events commit or roll back together", async () => {
  const storage = await openStorage("libsql::memory:");
  try {
    await storage.createSchema();
    const scope = { tenant: "default", projectId: "", ownerId: "ann" };
    const category = { ...scope, id: "category", name: "workflow" };
    const label = { ...scope, id: "rolled-back", name: "private", color: null, categoryId: category.id };
    const rolledBack = await storage.unitOfWork();
    await rolledBack.labels.createCategory(category);
    await rolledBack.labels.create(label);
    await rolledBack.labels.setAssignments(scope, LabelTargetKind.Agent, "agent", [label.id]);
    await rolledBack.rollback();
    const read = await storage.unitOfWork();
    expect(await read.labels.list(scope)).toEqual([]);
    expect(await read.labels.listCategories(scope)).toEqual([]);
    expect(await read.labels.listAssignments(scope, LabelTargetKind.Agent)).toEqual([]);
    await read.commit();
    const em = (storage as MikroStorage).mikro.em.fork();
    expect(await em.count(EventLogEntity, { type: EventType.LabelsChanged })).toBe(0);
    const committed = await storage.unitOfWork();
    await committed.labels.createCategory(category);
    await committed.labels.create({ ...label, id: "committed" });
    await committed.commit();
    const events = await em.find(EventLogEntity, { type: EventType.LabelsChanged });
    expect(events).toHaveLength(2);
    expect(events[0]!.data).toMatchObject({ tenant: "default", owner_id: "ann", project_id: null });
  } finally {
    await storage.close();
  }
});

test("database uniqueness collisions become typed label conflicts and preserve committed rows", async () => {
  const storage = await openStorage("libsql::memory:");
  try {
    await storage.createSchema();
    const scope = { tenant: "default", projectId: "", ownerId: "ann" };
    const first = await storage.unitOfWork();
    await first.labels.create({ ...scope, id: "first", name: "same", color: null, categoryId: null });
    await first.commit();
    const duplicate = await storage.unitOfWork();
    await expect(duplicate.labels.create({ ...scope, id: "second", name: "same", color: null, categoryId: null })).rejects.toMatchObject({ code: AiErrorCode.LabelConflict });
    await duplicate.rollback();
    const read = await storage.unitOfWork();
    expect((await read.labels.list(scope)).map(label => label.id)).toEqual(["first"]);
    await read.commit();
  } finally {
    await storage.close();
  }
});
