import { describe, expect, test } from "bun:test";

import { ISSUE_LIMITS, IssueActorKind, IssueEventKind, IssueLinkRole, IssueState } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { newProject, newSessionProject } from "@agent-harness/sessions/records/index";
import type { Issue } from "@agent-harness/sessions/records/index";
import { ISSUE_LABEL_KEY, childLabels, delegateBrief, settleIssueFor, settleOf, startIssueFor } from "@agent-harness/sessions/services/DelegateIssues";
import { IssueService } from "@agent-harness/sessions/services/Issues";
import { fresh } from "../db/support";

const ann: AiCaller = { id: "ann", name: null, kind: "user" };

async function world() {
  const { uow, clock } = fresh();
  const project = newProject({ tenant: "default", name: "P", slug: "p", rootPath: "/p", ownerId: ann.id });
  await uow.projects.create(project);
  await uow.sessionProjects.bind(newSessionProject({ sessionId: "chat-1", projectId: project.id }));
  const service = new IssueService({ uow, clock, tenant: "default", access: new OwnerOnly("default") });
  const made = await service.create(ann, { title: "Fix login", body: "The form hangs.", sessionId: "chat-1" });
  return { service, issue: made.issue };
}

describe("the issue is passed to the child", () => {
  test("the child carries the number as a label and keeps the lead's", () => {
    expect(childLabels({ team: "a" }, 4)).toEqual({ team: "a", [ISSUE_LABEL_KEY]: "4" });
    expect(childLabels({ team: "a" }, null)).toEqual({ team: "a" });
  });

  test("the brief carries the issue as scrubbed data, then the task", () => {
    const brief = delegateBrief({ number: 4, title: "Fix login", body: "key SECRET" }, "do it", (text) => text.replace("SECRET", "[x]"));
    expect(brief).toContain("issue #4");
    expect(brief).toContain("Title: Fix login");
    expect(brief).toContain("key [x]");
    expect(brief.endsWith("do it")).toBe(true);
  });
});

describe("the issue follows the delegate", () => {
  test.each([[IssueState.Open], [IssueState.InProgress]])("a start from %s assigns the agent, is in progress and links the session", async (from) => {
    const { service, issue } = await world();
    if (from === IssueState.InProgress) {
      await service.update(ann, issue.id, { state: IssueState.InProgress });
    }
    const current = (await service.get(ann, issue.id)).issue;
    await startIssueFor(service, ann, { issue: current, delegate: "builder", childSessionId: "child-1", childTurnId: "turn-1", jobId: null, agentRef: "builder" });
    const after = (await service.get(ann, issue.id)).issue;
    expect([after.state, after.assigneeKind, after.assigneeRef]).toEqual([IssueState.InProgress, IssueActorKind.Agent, "builder"]);
    const comments = (await service.events(ann, issue.id)).filter((event) => event.kind === IssueEventKind.Commented);
    expect(JSON.stringify(comments[0]?.data)).toContain("child-1");
  });

  test.each<[AiTurnOutcome, IssueState, string]>([
    [AiTurnOutcome.Completed, IssueState.InReview, "all done"],
    [AiTurnOutcome.Failed, IssueState.InProgress, "failed"],
    [AiTurnOutcome.Canceled, IssueState.InProgress, "was stopped"],
    [AiTurnOutcome.Exhausted, IssueState.InProgress, "budget"],
    [AiTurnOutcome.Suspended, IssueState.InProgress, "wait for a person"],
  ])("a turn that ends %s leaves the issue %s with a comment", async (status, state, words) => {
    const { service, issue } = await world();
    await startIssueFor(service, ann, { issue, delegate: "builder", childSessionId: "child-1", childTurnId: "turn-1", jobId: null, agentRef: "builder" });
    await settleIssueFor(service, ann, issue.id, "builder", settleOf("builder", status, "all done"));
    expect((await service.get(ann, issue.id)).issue.state).toBe(state);
    const last = (await service.events(ann, issue.id)).filter((event) => event.kind === IssueEventKind.Commented).at(-1);
    expect(JSON.stringify(last?.data)).toContain(words);
  });

  test("a result is scrubbed and capped to the comment limit", () => {
    const settle = settleOf("builder", AiTurnOutcome.Completed, `${"x".repeat(ISSUE_LIMITS.comment * 2)} SECRET`, (text) => text.replace("SECRET", "[x]"));
    expect(settle.comment.length).toBeLessThanOrEqual(ISSUE_LIMITS.comment);
  });
});

describe("the worker link", () => {
  const start = (service: IssueService, issue: Issue, over: Partial<Parameters<typeof startIssueFor>[2]> = {}) =>
    startIssueFor(service, ann, { issue, delegate: "builder", childSessionId: "child-1", childTurnId: "turn-1", jobId: null, agentRef: "builder", ...over });
  const rows = async (service: IssueService, issue: Issue) => (await service.links(ann, issue.id)).map((link) => [link.role, link.sessionId, link.turnId, link.jobId, link.agentRef]);
  const linkedEvents = async (service: IssueService, issue: Issue) => (await service.events(ann, issue.id)).filter((event) => event.kind === IssueEventKind.Linked);

  test.each([
    ["a start", [{}], [[IssueLinkRole.Worker, "child-1", "turn-1", null, "builder"]], 1],
    ["a start with a job", [{ jobId: "job-1" }], [[IssueLinkRole.Worker, "child-1", "turn-1", "job-1", "builder"]], 1],
    ["a duplicate delivery", [{}, {}], [[IssueLinkRole.Worker, "child-1", "turn-1", null, "builder"]], 1],
    [
      "a retry in a new child turn",
      [{}, { childSessionId: "child-2", childTurnId: "turn-2" }],
      [
        [IssueLinkRole.Worker, "child-1", "turn-1", null, "builder"],
        [IssueLinkRole.Worker, "child-2", "turn-2", null, "builder"],
      ],
      2,
    ],
  ])("%s", async (_name, starts, want, events) => {
    const { service, issue } = await world();
    for (const over of starts) await start(service, (await service.get(ann, issue.id)).issue, over);
    expect(await rows(service, issue)).toEqual(want);
    expect(await linkedEvents(service, issue)).toHaveLength(events);
  });

  test("the linked event holds the ids and the view carries the links", async () => {
    const { service, issue } = await world();
    await start(service, issue, { jobId: "job-1" });
    expect((await linkedEvents(service, issue))[0]?.data).toEqual({ role: "worker", session_id: "child-1", turn_id: "turn-1", job_id: "job-1", agent_ref: "builder" });
    expect((await service.get(ann, issue.id)).links).toHaveLength(1);
    expect((await service.list(ann, { sessionId: "chat-1" }))[0]?.links).toHaveLength(1);
  });
});
