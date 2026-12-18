import { describe, expect, test } from "bun:test";

import { IssueActorKind, IssueCloseReason, IssueEventKind, IssueLinkRole, IssueState } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AiJobState } from "@agent-harness/agent/tools/Jobs";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { newProject, newSession, newSessionProject, newSessionSettings, newSessionType } from "@agent-harness/sessions/records/index";
import {
  ISSUE_LABEL_KEY,
  delegateResultNotes,
  isReviewRun,
  linkedTurnOf,
  reviewBrief,
  reviewRequiredFor,
  settleIssueFor,
  settleOf,
  startIssueFor,
  startReviewFor,
} from "@agent-harness/sessions/services/DelegateIssues";
import { IssueService } from "@agent-harness/sessions/services/Issues";
import { fresh } from "../db/support";

const ann: AiCaller = { id: "ann", name: null, kind: "user" };

/** A lead chat bound to a project, an issue on its board, and the setting of the lead. */
async function world(review: "off" | "reviewer" = "reviewer") {
  const { uow, clock } = fresh();
  await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  const lead = newSession({ agentRef: "orchestrator", sessionType: "chat", ownerId: ann.id });
  await uow.sessions.add(lead);
  await uow.sessionSettings.add(newSessionSettings({ sessionId: lead.id, version: 1, config: { delegation: { review } } as never, createdAt: clock.now() }));
  const project = newProject({ tenant: "default", name: "P", slug: "p", rootPath: "/p", ownerId: ann.id });
  await uow.projects.create(project);
  await uow.sessionProjects.bind(newSessionProject({ sessionId: lead.id, projectId: project.id }));
  const service = new IssueService({ uow, clock, tenant: "default", access: new OwnerOnly("default") });
  const made = await service.create(ann, { title: "Fix login", body: "The form hangs.", sessionId: lead.id });
  const child = async (agentRef: string) => {
    const row = newSession({ agentRef, sessionType: "chat", ownerId: ann.id, labels: { [ISSUE_LABEL_KEY]: String(made.issue.number) }, parentSessionId: lead.id });
    await uow.sessions.add(row);
    return row;
  };
  return { uow, service, lead, issue: made.issue, child };
}

const events = async (service: IssueService, id: string) => (await service.events(ann, id)).filter((event) => event.kind === IssueEventKind.Commented);

describe("review-run detection", () => {
  test.each([
    [IssueState.Open, false],
    [IssueState.InProgress, false],
    [IssueState.InReview, true],
    [IssueState.Closed, false],
  ])("an issue %s: review run is %s", (state, want) => {
    expect(isReviewRun({ state })).toBe(want);
  });
});

describe("a review run starts", () => {
  test("state and assignee stay; a reviewer link with the ids and a comment are written", async () => {
    const { service, issue } = await world();
    await startIssueFor(service, ann, { issue, delegate: "builder", childSessionId: "w-1", childTurnId: "wt-1", jobId: null, agentRef: "builder" });
    await settleIssueFor(service, ann, issue.id, "builder", settleOf("builder", AiTurnOutcome.Completed, "done"));
    const before = (await service.get(ann, issue.id)).issue;
    await startReviewFor(service, ann, { issue: before, delegate: "reviewer", childSessionId: "r-1", childTurnId: "rt-1", jobId: "job-1", agentRef: "reviewer" });
    const after = (await service.get(ann, issue.id)).issue;
    expect([after.state, after.assigneeKind, after.assigneeRef]).toEqual([IssueState.InReview, IssueActorKind.Agent, "builder"]);
    expect((await service.links(ann, issue.id)).filter((link) => link.role === IssueLinkRole.Reviewer).map((link) => [link.sessionId, link.turnId, link.jobId, link.agentRef])).toEqual([["r-1", "rt-1", "job-1", "reviewer"]]);
    expect(JSON.stringify((await events(service, issue.id)).at(-1)?.data)).toContain("r-1");
  });

  test.each([
    ["both links", { sessionId: "lead-1", turnId: "t-origin" }, { sessionId: "w-1", turnId: "wt-1" }, ["session lead-1, turn t-origin", "sub-agent that did the work: w-1"]],
    ["no links", null, null, ["session unknown, turn unknown", "work: unknown"]],
  ])("the brief names the issue, the origin and the worker: %s", (_name, origin, worker, words) => {
    const brief = reviewBrief({ number: 4, title: "Fix SECRET", body: "" }, origin, worker, "judge it", (text) => text.replace("SECRET", "[x]"));
    for (const word of ["issue #4", "Title: Fix [x]", "issue_review", "agent_session", ...words]) expect(brief).toContain(word);
    expect(brief.endsWith("judge it")).toBe(true);
  });

  test("the origin is the first link and the worker the latest", () => {
    const links = [
      { role: IssueLinkRole.Origin, sessionId: "l", turnId: "t1" },
      { role: IssueLinkRole.Worker, sessionId: "w1", turnId: "a" },
      { role: IssueLinkRole.Worker, sessionId: "w2", turnId: "b" },
    ];
    expect(linkedTurnOf(links, IssueLinkRole.Origin)).toEqual({ sessionId: "l", turnId: "t1" });
    expect(linkedTurnOf(links, IssueLinkRole.Worker, true)).toEqual({ sessionId: "w2", turnId: "b" });
    expect(linkedTurnOf(links, IssueLinkRole.Reviewer)).toBeNull();
  });
});

describe("a review run ends", () => {
  test.each<[AiTurnOutcome, string]>([
    [AiTurnOutcome.Failed, "failed"],
    [AiTurnOutcome.Canceled, "was stopped"],
    [AiTurnOutcome.Exhausted, "budget"],
    [AiTurnOutcome.Suspended, "wait for a person"],
  ])("a review that ends %s leaves the task in review with a comment", async (status, words) => {
    const { service, issue } = await world();
    await service.update(ann, issue.id, { state: IssueState.InReview });
    await settleIssueFor(service, ann, issue.id, "reviewer", settleOf("reviewer", status, "", undefined, true));
    expect((await service.get(ann, issue.id)).issue.state).toBe(IssueState.InReview);
    const text = JSON.stringify((await events(service, issue.id)).at(-1)?.data);
    expect(text).toContain(words);
    expect(text).toContain("in review");
  });

  test("a review that completes moves nothing: the verdict call does", () => {
    expect(settleOf("reviewer", AiTurnOutcome.Completed, "looks fine", undefined, true).state).toBeNull();
  });

  test("flow: worker completes, review run, complete closes", async () => {
    const { service, issue } = await world();
    await startIssueFor(service, ann, { issue, delegate: "builder", childSessionId: "w-1", childTurnId: "wt-1", jobId: null, agentRef: "builder" });
    await settleIssueFor(service, ann, issue.id, "builder", settleOf("builder", AiTurnOutcome.Completed, "done"));
    expect((await service.get(ann, issue.id)).issue.state).toBe(IssueState.InReview);
    await startReviewFor(service, ann, { issue, delegate: "reviewer", childSessionId: "r-1", childTurnId: "rt-1", jobId: null, agentRef: "reviewer" });
    await settleIssueFor(service, ann, issue.id, "reviewer", settleOf("reviewer", AiTurnOutcome.Completed, "ok", undefined, true));
    await service.update(ann, issue.id, { state: IssueState.Closed, closeReason: IssueCloseReason.Completed, reviewRun: true });
    const done = (await service.get(ann, issue.id)).issue;
    expect([done.state, done.closeReason]).toEqual([IssueState.Closed, IssueCloseReason.Completed]);
  });

  test("flow: incomplete goes back to in progress", async () => {
    const { service, issue } = await world();
    await service.update(ann, issue.id, { state: IssueState.InReview });
    await service.update(ann, issue.id, { state: IssueState.InProgress, reviewRun: true });
    expect((await service.get(ann, issue.id)).issue.state).toBe(IssueState.InProgress);
  });
});

describe("the review request on a delegate result", () => {
  test.each<[string, "off" | "reviewer", string, number, AiJobState, IssueState, boolean]>([
    ["setting reviewer, builder, no rounds, done", "reviewer", "builder", 0, AiJobState.Succeeded, IssueState.InReview, true],
    ["one round", "reviewer", "builder", 1, AiJobState.Succeeded, IssueState.InReview, true],
    ["two rounds", "reviewer", "builder", 2, AiJobState.Succeeded, IssueState.InReview, false],
    ["setting off", "off", "builder", 0, AiJobState.Succeeded, IssueState.InReview, false],
    ["another agent", "reviewer", "explorer", 0, AiJobState.Succeeded, IssueState.InReview, false],
    ["a failed job", "reviewer", "builder", 0, AiJobState.Failed, IssueState.InReview, false],
    ["the issue not in review", "reviewer", "builder", 0, AiJobState.Succeeded, IssueState.InProgress, false],
  ])("%s", async (_name, setting, agent, rounds, state, issueState, want) => {
    const { uow, service, lead, issue, child } = await world(setting);
    const row = await child(agent);
    await service.update(ann, issue.id, { state: issueState === IssueState.InReview ? IssueState.InReview : IssueState.InProgress });
    for (let round = 0; round < rounds; round += 1) {
      await startReviewFor(service, ann, { issue, delegate: "reviewer", childSessionId: `r-${round}`, childTurnId: `rt-${round}`, jobId: null, agentRef: "reviewer" });
    }
    const notes = await delegateResultNotes(uow, { sessionId: lead.id, childSessionId: row.id, state });
    expect(notes).toEqual({ issue: issue.number, review: want });
  });

  test("a job with no child or no issue label has no notes", async () => {
    const { uow, lead } = await world();
    const bare = newSession({ agentRef: "builder", sessionType: "chat", ownerId: ann.id });
    await uow.sessions.add(bare);
    for (const childSessionId of [null, bare.id]) {
      expect(await delegateResultNotes(uow, { sessionId: lead.id, childSessionId, state: AiJobState.Succeeded })).toEqual({ issue: null, review: false });
    }
  });
});

describe("the close refusal follows the setting", () => {
  test.each([
    ["reviewer", true],
    ["off", false],
  ] as const)("setting %s: refusal is %s", async (setting, want) => {
    const { uow, lead } = await world(setting);
    expect(await reviewRequiredFor(uow, lead.id)).toBe(want);
  });

  test.each([[null], ["no-such-session"]])("session %s: no refusal", async (id) => {
    const { uow } = await world();
    expect(await reviewRequiredFor(uow, id)).toBe(false);
  });
});
