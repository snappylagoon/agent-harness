import { expect, test } from "bun:test";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { LabelTargetKind } from "@agent-harness/protocol/Labels";

test("demo catalogue assignment survives rename and is removed with its label", async () => {
  const demo = createDemoBackend({ validate: true });
  try {
    const { label } = await demo.client.labels.create({ name: " Review ", color: "#ff0000" });
    await demo.client.labels.assignments.set({ targetKind: LabelTargetKind.Skill, targetId: "docs", labelIds: [label.id] });
    await demo.client.labels.update({ labelId: label.id, name: "shipping" });
    expect((await demo.client.labels.assignments.list({ targetKind: LabelTargetKind.Skill })).items).toEqual([{ targetId: "docs", labelId: label.id }]);
    await demo.client.labels.delete({ labelId: label.id });
    expect((await demo.client.labels.assignments.list({ targetKind: LabelTargetKind.Skill })).items).toEqual([]);
  } finally { await demo.client.close(); }
});

test("demo project task labels share identity with the legacy issue names", async () => {
  const demo = createDemoBackend({ validate: true });
  try {
    const project = await demo.client.projects.create({ name: "Labels" });
    const issue = await demo.client.issues.create({ projectId: project.id, title: "Docs", labels: ["review"] });
    const { label: personal } = await demo.client.labels.create({ name: "personal" });
    const { items: [label] } = await demo.client.labels.list({ projectId: project.id });
    expect(label?.name).toBe("review");
    const scope = { projectId: project.id, labelId: label!.id };
    expect((await demo.client.labels.assignments.list({ projectId: project.id, targetKind: LabelTargetKind.Issue })).items).toEqual([{ targetId: issue.id, labelId: label!.id }]);
    await expect(demo.client.labels.assignments.set({ projectId: project.id, targetKind: LabelTargetKind.Issue, targetId: issue.id, labelIds: [personal.id] })).rejects.toThrow();
    await demo.client.labels.update({ ...scope, name: "release" });
    expect((await demo.client.issues.get({ issueId: issue.id })).labels).toEqual(["release"]);
    await demo.client.labels.delete(scope);
    expect((await demo.client.issues.get({ issueId: issue.id })).labels).toEqual([]);
    expect((await demo.client.labels.list({ projectId: project.id })).items).toEqual([]);
  } finally { await demo.client.close(); }
});
