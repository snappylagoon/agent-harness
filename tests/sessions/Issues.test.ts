import { describe, expect, test } from "bun:test";

import {
  AiErrorCode,
  ISSUE_LIMITS,
  ISSUE_STATES,
  ISSUE_TRANSITIONS,
  IssueActorKind,
  IssueCloseReason,
  IssueEventKind,
  IssueState,
  ProjectRole,
  issueTransitionAllowed,
} from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { newProject, newProjectPerson, newSessionProject } from "@agent-harness/sessions/records/index";
import { IssueService } from "@agent-harness/sessions/services/Issues";
import { fresh } from "../db/support";

const ann: AiCaller = { id: "ann", name: null, kind: "user" };
const bob: AiCaller = { id: "bob", name: null, kind: "user" };
const eve: AiCaller = { id: "eve", name: null, kind: "user" };

async function world() {
  const { uow, clock } = fresh();
  const project = newProject({ tenant: "default", name: "P", slug: "p", rootPath: "/p", ownerId: ann.id });
  await uow.projects.create(project);
  await uow.sessionProjects.bind(newSessionProject({ sessionId: "chat-1", projectId: project.id }));
  await uow.projectPeople.add(newProjectPerson({ projectId: project.id, person: bob.id, role: ProjectRole.Viewer }));
  const service = new IssueService({ uow, clock, tenant: "default", access: new OwnerOnly("default") });
  return { service, project, uow, clock };
}

const code = async (work: Promise<unknown>): Promise<string | null> => await work.then(() => null, (error: { code?: string }) => error.code ?? "?");

describe("transition table", () => {
  const cases = ISSUE_STATES.flatMap((from) => ISSUE_STATES.map((to) => [from, to] as const));
  test.each(cases)("%s -> %s", (from, to) => {
    expect(issueTransitionAllowed(from, to)).toBe(from !== to && ISSUE_TRANSITIONS[from].includes(to));
  });

  test("a closed issue reopens, and an issue never stays in its own state", () => {
    expect(issueTransitionAllowed(IssueState.Closed, IssueState.Open)).toBe(true);
    expect(issueTransitionAllowed(IssueState.Closed, IssueState.InReview)).toBe(false);
    expect(issueTransitionAllowed(IssueState.Open, IssueState.Open)).toBe(false);
  });
});

describe("state and close reason", () => {
  test("close needs a reason, a reopen clears it, each is logged", async () => {
    const { service } = await world();
    const { issue } = await service.create(ann, { title: "t", sessionId: "chat-1" });
    expect(await code(service.update(ann, issue.id, { state: IssueState.Closed }))).toBe(AiErrorCode.IssueInvalid);
    const closed = await service.update(ann, issue.id, { state: IssueState.Closed, closeReason: IssueCloseReason.Completed });
    expect(closed.issue.closeReason).toBe(IssueCloseReason.Completed);
    expect(closed.issue.closedAt).not.toBeNull();
    const reopened = await service.update(ann, issue.id, { state: IssueState.Open });
    expect(reopened.issue.closeReason).toBeNull();
    expect(reopened.issue.closedAt).toBeNull();
    const kinds = (await service.events(ann, issue.id)).map((event) => event.kind);
    expect(kinds).toEqual([IssueEventKind.Created, IssueEventKind.StateChanged, IssueEventKind.Reopened]);
  });

  test.each([
    [{ closeReason: IssueCloseReason.Completed }, AiErrorCode.IssueInvalid],
    [{ state: IssueState.Closed, closeReason: IssueCloseReason.Duplicate }, null],
  ])("update %j", async (input, expected) => {
    const { service, project } = await world();
    const { issue } = await service.create(ann, { title: "t", projectId: project.id });
    expect(await code(service.update(ann, issue.id, input))).toBe(expected);
  });

  test("a closed issue cannot jump to in_review", async () => {
    const { service, project } = await world();
    const { issue } = await service.create(ann, { title: "t", projectId: project.id });
    await service.update(ann, issue.id, { state: IssueState.Closed, closeReason: IssueCloseReason.NotPlanned });
    expect(await code(service.update(ann, issue.id, { state: IssueState.InReview }))).toBe(AiErrorCode.IssueTransitionInvalid);
  });
});

describe("compare-and-set and numbers", () => {
  test("a stale write is a conflict", async () => {
    const { service, project } = await world();
    const { issue } = await service.create(ann, { title: "t", projectId: project.id });
    await service.update(ann, issue.id, { title: "one" });
    expect(await code(service.update(ann, issue.id, { title: "two", expectedUpdatedAt: issue.updatedAt }))).toBe(AiErrorCode.IssueConflict);
  });

  test("numbers count per project", async () => {
    const { service, project } = await world();
    const a = await service.create(ann, { title: "a", projectId: project.id });
    const b = await service.create(ann, { title: "b", projectId: project.id });
    expect([a.issue.number, b.issue.number]).toEqual([1, 2]);
    expect((await service.getByNumber(ann, project.id, 2)).issue.id).toBe(b.issue.id);
  });
});

describe("boards", () => {
  test("a session board is a subset of the project board", async () => {
    const { service, project } = await world();
    const onChat = await service.create(ann, { title: "chat", sessionId: "chat-1", labels: ["Bug", "bug"] });
    await service.create(ann, { title: "project", projectId: project.id });
    expect(onChat.issue.projectId).toBe(project.id);
    expect(onChat.labels).toEqual(["bug"]);
    const board = (await service.list(ann, { projectId: project.id })).map((one) => one.issue.title);
    const chat = (await service.list(ann, { sessionId: "chat-1" })).map((one) => one.issue.title);
    expect(chat).toEqual(["chat"]);
    expect(board).toEqual(expect.arrayContaining(chat));
    expect(board.length).toBe(2);
  });

  test("filters: state, assignee, label", async () => {
    const { service, project } = await world();
    const a = await service.create(ann, { title: "a", projectId: project.id, labels: ["x"], assignee: { kind: IssueActorKind.Agent, ref: "builder" } });
    await service.create(ann, { title: "b", projectId: project.id });
    await service.update(ann, a.issue.id, { state: IssueState.InProgress });
    const titles = async (filter: object) => (await service.list(ann, { projectId: project.id, ...filter })).map((one) => one.issue.title);
    expect(await titles({ state: IssueState.InProgress })).toEqual(["a"]);
    expect(await titles({ assignee: { kind: IssueActorKind.Agent, ref: "builder" } })).toEqual(["a"]);
    expect(await titles({ label: "x" })).toEqual(["a"]);
    expect(await titles({ limit: 1, offset: 1 })).toEqual(["b"]);
  });
});

describe("access", () => {
  test("a viewer reads, never writes; a stranger finds nothing", async () => {
    const { service, project } = await world();
    const { issue } = await service.create(ann, { title: "t", projectId: project.id });
    expect((await service.get(bob, issue.id)).issue.id).toBe(issue.id);
    expect(await code(service.create(bob, { title: "x", projectId: project.id }))).toBe(AiErrorCode.ProjectForbidden);
    expect(await code(service.update(bob, issue.id, { title: "x" }))).toBe(AiErrorCode.ProjectForbidden);
    expect(await code(service.comment(bob, issue.id, "hi"))).toBe(AiErrorCode.ProjectForbidden);
    expect(await code(service.get(eve, issue.id))).toBe(AiErrorCode.IssueNotFound);
  });
});

describe("caps and the log", () => {
  test.each([
    ["empty title", { title: "  " }],
    ["long title", { title: "x".repeat(ISSUE_LIMITS.title + 1) }],
    ["long body", { title: "t", body: "x".repeat(ISSUE_LIMITS.body + 1) }],
    ["long label", { title: "t", labels: ["x".repeat(ISSUE_LIMITS.label + 1)] }],
    ["too many labels", { title: "t", labels: Array.from({ length: ISSUE_LIMITS.labelsPerIssue + 1 }, (_, i) => `l${i}`) }],
  ])("%s is refused", async (_name, input) => {
    const { service, project } = await world();
    expect(await code(service.create(ann, { ...input, projectId: project.id }))).toBe(AiErrorCode.IssueInvalid);
  });

  test("no project and no session is refused", async () => {
    const { service } = await world();
    expect(await code(service.create(ann, { title: "t" }))).toBe(AiErrorCode.IssueInvalid);
  });

  test("assign, label and comment append events in order", async () => {
    const { service, project } = await world();
    const { issue } = await service.create(ann, { title: "t", projectId: project.id });
    await service.update(ann, issue.id, { assignee: { kind: IssueActorKind.Agent, ref: "builder" }, labels: ["a"] });
    await service.update(ann, issue.id, { labels: [] });
    await service.comment(ann, issue.id, " done ");
    const events = await service.events(ann, issue.id);
    expect(events.map((e) => e.kind)).toEqual([
      IssueEventKind.Created,
      IssueEventKind.Assigned,
      IssueEventKind.Labeled,
      IssueEventKind.Unlabeled,
      IssueEventKind.Commented,
    ]);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(events[4]?.data).toEqual({ text: "done" });
    expect(await code(service.comment(ann, issue.id, "x".repeat(ISSUE_LIMITS.comment + 1)))).toBe(AiErrorCode.IssueInvalid);
  });
});

describe("the close of a task in review while a review run is required", () => {
  const agent = { kind: IssueActorKind.Agent, ref: "builder" } as const;
  const person = { kind: IssueActorKind.Person, ref: "ann" } as const;
  const closing = { state: IssueState.Closed, closeReason: IssueCloseReason.Completed } as const;
  test.each([
    ["an agent", true, IssueState.InReview, { actor: agent }, AiErrorCode.IssueReviewRequired],
    ["a person with no actor", true, IssueState.InReview, {}, null],
    ["a person as the actor", true, IssueState.InReview, { actor: person }, null],
    ["a review run", true, IssueState.InReview, { actor: agent, reviewRun: true }, null],
    ["an agent, the setting off", false, IssueState.InReview, { actor: agent }, null],
    ["an agent, the task not in review", true, IssueState.InProgress, { actor: agent }, null],
  ])("%s", async (_name, required, from, extra, expected) => {
    const { uow, clock, project } = await world();
    const service = new IssueService({ uow, clock, tenant: "default", access: new OwnerOnly("default"), reviewRequired: () => required });
    const { issue } = await service.create(ann, { title: "t", sessionId: "chat-1" });
    await service.update(ann, issue.id, { state: IssueState.InProgress });
    if (from === IssueState.InReview) {
      await service.update(ann, issue.id, { state: IssueState.InReview });
    }
    expect(project.id).toBe(issue.projectId);
    expect(await code(service.update(ann, issue.id, { ...closing, ...extra }))).toBe(expected);
  });

  test("the review check gets the unit the service holds, not a second one", async () => {
    const { uow, clock } = await world();
    const seen: unknown[] = [];
    const service = new IssueService({ uow, clock, tenant: "default", access: new OwnerOnly("default"), reviewRequired: (_project, _session, given) => (seen.push(given), false) });
    const { issue } = await service.create(ann, { title: "t", sessionId: "chat-1" });
    await service.update(ann, issue.id, { state: IssueState.InProgress });
    await service.update(ann, issue.id, { state: IssueState.InReview });
    await service.update(ann, issue.id, { ...closing, actor: agent });
    expect(seen).toEqual([uow]);
  });
});
