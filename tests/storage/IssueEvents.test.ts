import { afterAll, describe, expect, test } from "bun:test";

import { IssueActorKind, ISSUE_EVENT_KINDS, IssueEventKind } from "@agent-harness/core";
import { EventType } from "../../packages/event-bus/src";
import { newIssue, newIssueEvent, newMilestone, newProject } from "@agent-harness/sessions";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { openTestStore, type TestStore } from "../event-bus/StoreSupport";

const store: TestStore = await openTestStore();
afterAll(async () => await store.close());

type Logged = { type: string; subject: string | null; data: Record<string, unknown> };

async function eventsAfter(seq: number, storage = store.storage): Promise<Logged[]> {
  const fresh = await storage.unitOfWork();
  try {
    return await (fresh as unknown as { eventLog: { read(a: number, l: number): Promise<Logged[]> } }).eventLog.read(seq, 100);
  } finally {
    await fresh.commit();
  }
}

async function head(): Promise<number> {
  const fresh = await store.storage.unitOfWork();
  try {
    return await (fresh as unknown as { eventLog: { head(): Promise<number> } }).eventLog.head();
  } finally {
    await fresh.commit();
  }
}

async function seed() {
  const uow = await store.storage.unitOfWork();
  const project = newProject({ tenant: "default", name: "P", slug: `p${Math.random().toString(36).slice(2)}`, rootPath: "/p", ownerId: "ann" });
  await uow.projects.create(project);
  const issue = newIssue({ tenant: "default", projectId: project.id, title: "SECRET-TITLE", body: "SECRET-BODY", createdByKind: IssueActorKind.Person, createdByRef: "ann" });
  await uow.issues.create(issue);
  await uow.commit();
  return { project, issue };
}

const log = async (uow: ISessionUnitOfWork, issueId: string, kind: IssueEventKind, data: Record<string, unknown> = {}) =>
  await uow.issues.appendEvent(newIssueEvent({ issueId, kind, actorKind: IssueActorKind.Agent, actorRef: "coder", data }));

const WANT: Record<IssueEventKind, string> = {
  created: EventType.IssueCreated,
  commented: EventType.IssueCommented,
  assigned: EventType.IssueAssigned,
  state_changed: EventType.IssueUpdated,
  reopened: EventType.IssueUpdated,
  updated: EventType.IssueUpdated,
  labeled: EventType.IssueUpdated,
  unlabeled: EventType.IssueUpdated,
  linked: EventType.IssueUpdated,
};

describe("issue log rows publish bus events", () => {
  test.each(ISSUE_EVENT_KINDS)("each issue log kind publishes its bus type once, in the writer's transaction: %s", async (kind) => {
    const { issue, project } = await seed();
    const before = await head();
    const uow = await store.storage.unitOfWork();
    await log(uow, issue.id, kind, { text: "SECRET-COMMENT" });
    await uow.commit();
    const found = await eventsAfter(before);
    expect(found.map((one) => one.type)).toEqual([WANT[kind]]);
    expect(found[0]!.subject).toBe(issue.id);
    expect(found[0]!.data).toMatchObject({ issue_id: issue.id, project_id: project.id, tenant: "default", number: 1, issue_event_seq: 1, kind, actor_id: "coder", actor_kind: "agent" });
  });

  test("a rolled back writer publishes nothing", async () => {
    const { issue } = await seed();
    const before = await head();
    const uow = await store.storage.unitOfWork();
    await log(uow, issue.id, IssueEventKind.Commented);
    await uow.rollback();
    expect(await eventsAfter(before)).toEqual([]);
  });

  test.each([
    ["an assign", { from: null, to: { kind: "agent", ref: "coder" } }, "agent", "coder"],
    ["an unassign", { from: { kind: "agent", ref: "coder" }, to: null }, null, null],
  ])("%s names the assignee, null on removal", async (_name, data, kind, ref) => {
    const { issue } = await seed();
    const before = await head();
    const uow = await store.storage.unitOfWork();
    await log(uow, issue.id, IssueEventKind.Assigned, data);
    await uow.commit();
    expect((await eventsAfter(before))[0]!.data).toMatchObject({ assignee_kind: kind, assignee_ref: ref });
  });

  test("a state change carries change = the log kind; several rows give several events", async () => {
    const { issue } = await seed();
    const before = await head();
    const uow = await store.storage.unitOfWork();
    await log(uow, issue.id, IssueEventKind.Labeled, { label: "x" });
    await log(uow, issue.id, IssueEventKind.StateChanged);
    await uow.commit();
    const found = await eventsAfter(before);
    expect(found.map((one) => [one.data["change"], one.data["issue_event_seq"]])).toEqual([["labeled", 1], ["state_changed", 2]]);
  });

  test("issue events carry ids only", async () => {
    const { issue } = await seed();
    const before = await head();
    const uow = await store.storage.unitOfWork();
    await log(uow, issue.id, IssueEventKind.Commented, { text: "SECRET-COMMENT" });
    await log(uow, issue.id, IssueEventKind.Updated, { fields: ["title"] });
    await log(uow, issue.id, IssueEventKind.Linked, { role: "worker", session_id: "SECRET-SESSION", turn_id: "SECRET-TURN" });
    await uow.commit();
    for (const one of await eventsAfter(before)) {
      expect(Object.keys(one.data)).not.toContain("title");
      expect(Object.keys(one.data)).not.toContain("body");
      expect(Object.keys(one.data)).not.toContain("text");
      expect(Object.keys(one.data)).not.toContain("session_id");
      expect(JSON.stringify(one.data)).not.toContain("SECRET");
    }
  });

  test("a second connection creating an issue is seen through the shared event log", async () => {
    const { project } = await seed();
    const before = await head();
    const other = await store.another();
    const uow = await other.unitOfWork();
    const issue = newIssue({ tenant: "default", projectId: project.id, title: "t", createdByKind: IssueActorKind.Person, createdByRef: "bob" });
    await uow.issues.create(issue);
    await log(uow, issue.id, IssueEventKind.Created);
    await uow.commit();
    expect((await eventsAfter(before)).map((one) => one.type)).toEqual([EventType.IssueCreated]);
  });
});

test.each([true, false])("a milestone write publishes only when committed (%s)", async (commit) => {
  const { project } = await seed();
  const milestone = newMilestone({ tenant: project.tenant, projectId: project.id, title: "Release" });
  const before = await head();
  const uow = await store.storage.unitOfWork();
  await uow.issues.createMilestone(milestone, "ann");
  if (commit) await uow.commit();
  else await uow.rollback();
  expect(await eventsAfter(before)).toMatchObject(commit ? [{
    type: EventType.IssueMilestoneChanged,
    subject: milestone.id,
    data: { project_id: project.id, milestone_id: milestone.id, tenant: project.tenant, actor_id: "ann", actor_kind: "person" },
  }] : []);
});
