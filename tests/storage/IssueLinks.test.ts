import { afterAll, describe, expect, test } from "bun:test";

import { IssueActorKind, IssueLinkRole } from "@agent-harness/core";
import { newIssue, newIssueLink, newProject } from "@agent-harness/sessions";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { openTestStore, type TestStore } from "../event-bus/StoreSupport";

const store: TestStore = await openTestStore();
afterAll(async () => await store.close());

/** A committed project with two issues. */
async function seed() {
  const uow = await store.storage.unitOfWork();
  const project = newProject({ tenant: "default", name: "P", slug: `p${Math.random().toString(36).slice(2)}`, rootPath: "/p", ownerId: "ann" });
  await uow.projects.create(project);
  const issues = [newIssue({ tenant: "default", projectId: project.id, title: "a", createdByKind: IssueActorKind.Person, createdByRef: "ann" }), newIssue({ tenant: "default", projectId: project.id, title: "b", createdByKind: IssueActorKind.Person, createdByRef: "ann" })];
  for (const issue of issues) await uow.issues.create(issue);
  await uow.commit();
  return { project, issues };
}

const link = (issueId: string, role: IssueLinkRole, sessionId: string, turnId: string) => newIssueLink({ issueId, role, sessionId, turnId });
const keys = async (uow: ISessionUnitOfWork, issueId: string) => (await uow.issues.listLinks(issueId)).map((row) => `${row.role}:${row.sessionId}:${row.turnId}`);

describe("issue links", () => {
  test.each([
    ["the same key", [[IssueLinkRole.Worker, "s1", "t1"], [IssueLinkRole.Worker, "s1", "t1"]], [true, false], ["worker:s1:t1"]],
    ["another turn", [[IssueLinkRole.Worker, "s1", "t1"], [IssueLinkRole.Worker, "s1", "t2"]], [true, true], ["worker:s1:t1", "worker:s1:t2"]],
    ["another role", [[IssueLinkRole.Origin, "s1", "t1"], [IssueLinkRole.Reviewer, "s1", "t1"]], [true, true], ["origin:s1:t1", "reviewer:s1:t1"]],
  ] as const)("addLink with %s", async (_name, adds, wrote, want) => {
    const { issues } = await seed();
    const uow = await store.storage.unitOfWork();
    const got: boolean[] = [];
    for (const [role, session, turn] of adds) got.push(await uow.issues.addLink(link(issues[0]!.id, role, session, turn)));
    await uow.commit();
    expect(got).toEqual([...wrote]);
    const read = await store.storage.unitOfWork();
    expect(await keys(read, issues[0]!.id)).toEqual([...want]);
    await read.commit();
  });

  test("listLinksOf gives the links of several issues; an empty list gives none", async () => {
    const { issues } = await seed();
    const uow = await store.storage.unitOfWork();
    await uow.issues.addLink(link(issues[0]!.id, IssueLinkRole.Origin, "s1", "t1"));
    await uow.issues.addLink(link(issues[1]!.id, IssueLinkRole.Origin, "s1", "t2"));
    await uow.commit();
    const read = await store.storage.unitOfWork();
    expect((await read.issues.listLinksOf(issues.map((one) => one.id))).map((row) => row.turnId).sort()).toEqual(["t1", "t2"]);
    expect(await read.issues.listLinksOf([])).toEqual([]);
    await read.commit();
  });

  test("removeByProject removes the links with the issues", async () => {
    const { project, issues } = await seed();
    const uow = await store.storage.unitOfWork();
    await uow.issues.addLink(link(issues[0]!.id, IssueLinkRole.Origin, "s1", "t1"));
    await uow.commit();
    const gone = await store.storage.unitOfWork();
    await gone.issues.removeByProject("default", project.id);
    await gone.commit();
    const read = await store.storage.unitOfWork();
    expect(await read.issues.listLinksOf(issues.map((one) => one.id))).toEqual([]);
    await read.commit();
  });
});
