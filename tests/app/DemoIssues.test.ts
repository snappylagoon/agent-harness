import { describe, expect, test } from "bun:test";

import { DEMO_ISSUE_TRANSITIONS, createIssues } from "@agent-harness/app/demo/Issues";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { ISSUE_TRANSITIONS } from "@agent-harness/core";
import { IssueLinkRole } from "@agent-harness/core/Issues";

// A clock that moves on every read, so each write has a new updated_at.
const setup = () => {
  let t = Date.UTC(2026, 11, 2);
  return createDemoBackend({ validate: true, clock: () => new Date((t += 1000)) }).client;
};
const board = async (client: ReturnType<typeof setup>) => {
  const project = await client.projects.create({ name: "Shop" });
  const { session } = await client.sessions.create({ title: "chat", project: project.id });
  return { project, session };
};

describe("demo issues", () => {
  test("the demo table is the core table", () => {
    expect(DEMO_ISSUE_TRANSITIONS).toEqual(ISSUE_TRANSITIONS);
    expect(typeof createIssues).toBe("function");
  });

  test("the link hook appends one link to the issue view", async () => {
    const demo = createDemoBackend({ validate: true });
    const project = await demo.client.projects.create({ name: "Shop" });
    const { id } = await demo.client.issues.create({ title: "A", projectId: project.id });
    demo.linkIssue(id, { role: IssueLinkRole.Worker, sessionId: "s1", turnId: "t1", jobId: null, agentRef: "builder" });
    const { links } = await demo.client.issues.get({ issueId: id });
    expect(links.map((one) => [one.role, one.sessionId, one.agentRef])).toEqual([[IssueLinkRole.Worker, "s1", "builder"]]);
  });

  test("create numbers per project, then moves through the states and is logged", async () => {
    const client = setup();
    const { project } = await board(client);
    const other = await client.projects.create({ name: "Other" });
    const first = await client.issues.create({ title: "A", projectId: project.id, labels: ["Bug", "bug"] });
    const second = await client.issues.create({ title: "B", projectId: project.id });
    const elsewhere = await client.issues.create({ title: "C", projectId: other.id });
    expect([first.number, second.number, elsewhere.number, first.state, first.labels]).toEqual([1, 2, 1, "open", ["bug"]]);
    expect(first.links).toEqual([]);
    await client.issues.update({ issueId: first.id, state: "in_progress" });
    const closed = await client.issues.update({ issueId: first.id, state: "closed", closeReason: "completed" });
    expect([closed.state, closed.closeReason, closed.closedAt === null]).toEqual(["closed", "completed", false]);
    const reopened = await client.issues.update({ issueId: first.id, state: "open" });
    expect([reopened.closeReason, reopened.closedAt]).toEqual([null, null]);
    await client.issues.comment({ issueId: first.id, text: "hi" });
    expect((await client.issues.events({ issueId: first.id })).items.map((e) => [e.seq, e.kind])).toEqual([[1, "created"], [2, "state_changed"], [3, "state_changed"], [4, "reopened"], [5, "commented"]]);
  });

  type First = { state?: "closed"; closeReason?: "completed" };
  test.each<[string, First, { state: "in_review" | "closed" }, string]>([
    ["closed to in_review", { state: "closed", closeReason: "completed" }, { state: "in_review" }, "issue_transition_invalid"],
    ["closing without a reason", {}, { state: "closed" }, "issue_invalid"],
  ])("%s is refused", async (_name, first, second, code) => {
    const client = setup();
    const { project } = await board(client);
    const issue = await client.issues.create({ title: "A", projectId: project.id });
    if (first.state !== undefined) {
      await client.issues.update({ issueId: issue.id, state: first.state, closeReason: first.closeReason });
    }
    await expect(client.issues.update({ issueId: issue.id, ...second })).rejects.toMatchObject({ code });
  });

  test("a write over a stale copy is a conflict", async () => {
    const client = setup();
    const { project } = await board(client);
    const issue = await client.issues.create({ title: "A", projectId: project.id });
    await client.issues.update({ issueId: issue.id, title: "B", expectedUpdatedAt: issue.updatedAt });
    await expect(client.issues.update({ issueId: issue.id, title: "C", expectedUpdatedAt: issue.updatedAt })).rejects.toMatchObject({ code: "issue_conflict" });
  });

  test("a chat's board is a subset of its project's board", async () => {
    const client = setup();
    const { project, session } = await board(client);
    await client.issues.create({ title: "project only", projectId: project.id });
    const onChat = await client.issues.create({ title: "on chat", sessionId: session.id });
    expect(onChat.projectId).toBe(project.id);
    expect((await client.issues.list({ projectId: project.id })).items).toHaveLength(2);
    expect((await client.issues.list({ sessionId: session.id })).items.map((i) => i.id)).toEqual([onChat.id]);
  });

  test("a chat outside a project and an unknown issue are refused", async () => {
    const client = setup();
    const { session } = await client.sessions.create({ title: "loose" });
    await expect(client.issues.create({ title: "A", sessionId: session.id })).rejects.toMatchObject({ code: "issue_invalid" });
    await expect(client.issues.get({ issueId: "nope" })).rejects.toMatchObject({ code: "issue_not_found" });
  });
});
