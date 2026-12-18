import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseAgentYaml } from "@agent-harness/core";
import { AiErrorCode, ISSUE_LIMITS, ISSUE_READ, ISSUE_REVIEW, ISSUE_TOOL_NAMES, ISSUE_WRITE, IssueCloseReason, IssueLinkRole, IssueReadScope, IssueReviewResult, IssueState, IssueWriteOp } from "@agent-harness/core";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { ISSUE_READ_DESCRIPTION, ISSUE_REVIEW_DESCRIPTION, issueToolSpecs, issueTools } from "@agent-harness/sessions/IssueTools";
import { ISSUE_LABEL_KEY } from "@agent-harness/sessions/services/DelegateIssues";
import { newProject, newSessionProject } from "@agent-harness/sessions/records/index";
import { fresh, seedSession, seedTurn } from "../db/support";

// The three issue tools (issue_read, issue_write with an op, issue_review) as a model calls them: on the board of the chat the call runs in, through the same service as the host.

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const scrub = (text: string): string => text.replace(/sk-[a-z0-9]{12,}/g, "[secret:detected:openai_key]");

async function world() {
  const made = fresh();
  const project = newProject({ tenant: "default", name: "P", slug: "p", rootPath: "/p", ownerId: ann.id });
  await made.uow.projects.create(project);
  const chat = (await seedSession(made.uow, { ownerId: ann.id, tenant: "default", agentRef: "orchestrator" })).session;
  const delegate = (await seedSession(made.uow, { ownerId: ann.id, tenant: "default", agentRef: "builder", parentSessionId: chat.id })).session;
  const bare = (await seedSession(made.uow, { ownerId: ann.id, tenant: "default" })).session;
  const reviewer = (await seedSession(made.uow, { ownerId: ann.id, tenant: "default", agentRef: "reviewer", parentSessionId: chat.id, labels: { [ISSUE_LABEL_KEY]: "1" } })).session;
  await made.uow.sessionProjects.bind(newSessionProject({ sessionId: reviewer.id, projectId: project.id }));
  await made.uow.sessionProjects.bind(newSessionProject({ sessionId: chat.id, projectId: project.id }));
  await made.uow.sessionProjects.bind(newSessionProject({ sessionId: delegate.id, projectId: project.id }));
  await made.uow.commit();
  const runtimes = issueTools({ open: async () => ({ uow: made.uow, release: async () => undefined }), tenant: "default", scrub });
  const call = async (tool: string, input: Record<string, unknown>, session: { id: string } | null = chat, caller = ann): Promise<AiToolOutcome> => {
    const runtime = runtimes.find((one) => (one as unknown as { spec: { tool: { name: string } } }).spec.tool.name === tool);
    return await runtime!.invoke(
      AiToolInvocationSchema.parse({
        callId: "c1",
        tool,
        input,
        enabled: aiToolListEverything(),
        caller,
        ...(session === null ? {} : { conversationId: session.id.replaceAll("-", "") }),
      }),
    );
  };
  /** The JSON a completed call gives, after its lead. */
  const json = (outcome: AiToolOutcome): any => {
    expect(outcome.kind).toBe("completed");
    const text = (outcome as { output: string }).output;
    return JSON.parse(text.slice(text.indexOf("{")));
  };
  return { call, json, chat, delegate, bare, reviewer, project, uow: made.uow };
}
type World = Awaited<ReturnType<typeof world>>;

describe("on the board of the chat", () => {
  test("create, update, comment and list", async () => {
    const w = await world();
    const made = w.json(await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "Fix login", body: "details", labels: ["Bug"] })).issue;
    expect(made).toMatchObject({ number: 1, state: IssueState.Open, labels: ["bug"], assignee: null, created_by: "orchestrator" });
    const child = w.json(await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "Sub", parent: 1 })).issue;
    expect(child.parent).toBe(1);
    const moved = w.json(await w.call(ISSUE_WRITE, { op: IssueWriteOp.Update, number: 1, state: IssueState.InProgress, assignee: "builder" })).issue;
    expect(moved).toMatchObject({ state: IssueState.InProgress, assignee: "builder" });
    expect(w.json(await w.call(ISSUE_WRITE, { op: IssueWriteOp.Comment, number: 1, text: "done" }))).toMatchObject({ number: 1 });
    const listed = w.json(await w.call(ISSUE_READ, { state: IssueState.InProgress }));
    expect(listed.issues.map((issue: { number: number }) => issue.number)).toEqual([1]);
    expect(w.json(await w.call(ISSUE_READ, {})).issues).toHaveLength(2);
  });

  test("a delegate files on the root chat and is the assignee", async () => {
    const w = await world();
    const made = w.json(await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "From delegate" }, w.delegate)).issue;
    expect(made).toMatchObject({ assignee: "builder", created_by: "builder" });
    expect(w.json(await w.call(ISSUE_READ, {}, w.chat)).issues).toHaveLength(1);
  });
});

describe("the scope of issue_read", () => {
  /** Task "mine" on the chat, "other chat" on a second chat of the same project, "elsewhere" on a chat of another project. */
  async function board() {
    const w = await world();
    const second = (await seedSession(w.uow, { ownerId: ann.id, tenant: "default", agentRef: "orchestrator" })).session;
    const other = newProject({ tenant: "default", name: "Q", slug: "q", rootPath: "/q", ownerId: ann.id });
    await w.uow.projects.create(other);
    const away = (await seedSession(w.uow, { ownerId: ann.id, tenant: "default", agentRef: "orchestrator" })).session;
    await w.uow.sessionProjects.bind(newSessionProject({ sessionId: second.id, projectId: w.project.id }));
    await w.uow.sessionProjects.bind(newSessionProject({ sessionId: away.id, projectId: other.id }));
    await w.uow.commit();
    await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "mine" }, w.chat);
    await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "other chat" }, second);
    await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "elsewhere" }, away);
    return { ...w, second, away };
  }
  const titles = (listed: { issues: { title: string }[] }) => listed.issues.map((issue) => issue.title);

  test.each([
    ["default is the project", {}, ["mine", "other chat"]],
    ["project", { scope: IssueReadScope.Project }, ["mine", "other chat"]],
    ["session", { scope: IssueReadScope.Session }, ["mine"]],
  ])("%s", async (_name, input, expected) => {
    const w = await board();
    expect(titles(w.json(await w.call(ISSUE_READ, input, w.chat)))).toEqual(expected);
  });

  test("a delegate reads the project too, and another project is never returned", async () => {
    const w = await board();
    expect(titles(w.json(await w.call(ISSUE_READ, {}, w.delegate)))).toEqual(["mine", "other chat"]);
    expect(titles(w.json(await w.call(ISSUE_READ, {}, w.away)))).toEqual(["elsewhere"]);
  });

  test("a chat with no project is still refused", async () => {
    const w = await board();
    expect(await w.call(ISSUE_READ, {}, w.bare)).toMatchObject({ kind: "failed", error: { code: AiErrorCode.IssueInvalid } });
  });
});

describe("the parent a delegate files under", () => {
  test.each([
    ["its own issue by default", { issue: "1" }, {}, 1],
    ["the explicit parent over its own issue", { issue: "1" }, { parent: 2 }, 2],
    ["no parent without an issue label", {}, {}, null],
    ["no parent for a non-numeric label", { issue: "abc" }, {}, null],
    ["no parent when its issue is not on the board", { issue: "9" }, {}, null],
  ])("%s", async (_name, labels, input, parent) => {
    const w = await world();
    await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "own" });
    await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "other" });
    w.delegate.labels = labels;
    await w.uow.sessions.save(w.delegate);
    const made = w.json(await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "sub", ...input }, w.delegate)).issue;
    expect(made.parent).toBe(parent);
  });

  test("a root chat files no parent", async () => {
    const w = await world();
    await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "own" });
    w.chat.labels = { issue: "1" };
    await w.uow.sessions.save(w.chat);
    expect(w.json(await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "sub" })).issue.parent).toBeNull();
  });
});

describe("refusals", () => {
  test.each([
    ["a chat with no project", (w: World) => w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "t" }, w.bare), AiErrorCode.IssueInvalid],
    ["a call in no session", (w: World) => w.call(ISSUE_READ, {}, null), "no_session"],
    ["a title over the cap", (w: World) => w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "x".repeat(ISSUE_LIMITS.title + 1) }), "invalid_input"],
    ["an unknown number", (w: World) => w.call(ISSUE_WRITE, { op: IssueWriteOp.Update, number: 9, state: IssueState.InReview }), AiErrorCode.IssueNotFound],
    ["an unknown parent", (w: World) => w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "t", parent: 9 }), AiErrorCode.IssueNotFound],
    ["a close without reason", (w: World) => w.call(ISSUE_WRITE, { op: IssueWriteOp.Update, number: 1, state: IssueState.Closed }), AiErrorCode.IssueInvalid],
    ["a state the issue cannot reach", async (w: World) => {
      await w.call(ISSUE_WRITE, { op: IssueWriteOp.Update, number: 1, state: IssueState.Closed, close_reason: "completed" });
      return await w.call(ISSUE_WRITE, { op: IssueWriteOp.Update, number: 1, state: IssueState.InReview });
    }, AiErrorCode.IssueTransitionInvalid],
    ["a caller who may not see the project", (w: World) => w.call(ISSUE_READ, {}, w.chat, bob), AiErrorCode.ProjectNotFound],
    ["a field of another op", (w: World) => w.call(ISSUE_WRITE, { op: IssueWriteOp.Comment, number: 1, text: "t", title: "x" }), "invalid_input"],
    ["a tenant in the input", (w: World) => w.call(ISSUE_READ, { tenant: "other" }), "invalid_input"],
  ])("%s", async (_name, ask, code) => {
    const w = await world();
    await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "first" });
    expect(await ask(w)).toMatchObject({ kind: "failed", error: { code } });
  });
});

test("secret text is scrubbed in what is written and what is returned", async () => {
  const w = await world();
  const made = w.json(await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "key sk-abcdefghijklmnop", body: "sk-abcdefghijklmnop" })).issue;
  expect(made.title).toBe("key [secret:detected:openai_key]");
  const stored = await w.uow.issues.getByNumber("default", w.project.id, 1);
  expect(stored?.body).toBe("[secret:detected:openai_key]");
});

describe("the shipped agents", () => {
  const tools = (name: string): readonly string[] =>
    (parseAgentYaml(readFileSync(join(import.meta.dir, "..", "..", "config", "agents", `${name}.agent.yaml`), "utf8")) as { ok: true; definition: { tools?: { enabled?: string[] } } }).definition.tools?.enabled ?? [];
  test.each([
    ["orchestrator", [ISSUE_READ, ISSUE_WRITE]],
    ["builder", [ISSUE_READ, ISSUE_WRITE]],
    ["reviewer", [ISSUE_READ, ISSUE_REVIEW]],
  ])("%s lists its issue tools", (name, expected) => {
    expect(tools(name)).toEqual(expect.arrayContaining(expected));
  });
  test("the reviewer cannot write issues", () => {
    expect(tools("reviewer")).not.toContain(ISSUE_WRITE);
  });
  test("the explorer does not", () => {
    expect(tools("explorer").filter((tool) => (ISSUE_TOOL_NAMES as readonly string[]).includes(tool))).toEqual([]);
  });
});

describe("the origin link of a created issue", () => {
  const turnOf = async (w: World, session: { id: string; activeTimelineId: string | null }) =>
    await seedTurn(w.uow, session as never, (await w.uow.timelines.get(session.activeTimelineId!))!, 0);

  test.each([
    ["a root turn", (w: World) => w.chat, "orchestrator"],
    ["a delegate turn", (w: World) => w.delegate, "builder"],
  ])("a create in %s links origin to that session, turn and agent", async (_name, pick, agent) => {
    const w = await world();
    const session = pick(w);
    const turn = await turnOf(w, session);
    await w.uow.commit();
    w.json(await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "T" }, session));
    const issue = (await w.uow.issues.getByNumber("default", w.project.id, 1))!;
    const links = await w.uow.issues.listLinks(issue.id);
    expect(links.map((link) => [link.role, link.sessionId, link.turnId, link.agentRef])).toEqual([[IssueLinkRole.Origin, session.id, turn.id, agent]]);
  });

  test("a create with no current turn writes no link", async () => {
    const w = await world();
    w.json(await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "T" }));
    const issue = (await w.uow.issues.getByNumber("default", w.project.id, 1))!;
    expect(await w.uow.issues.listLinks(issue.id)).toEqual([]);
  });
});

describe("issue_review", () => {
  /** Issue 1 on the board, moved to the state; the delegate that works on it is assigned. */
  async function inState(w: World, state: IssueState) {
    await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "work" });
    await w.call(ISSUE_WRITE, { op: IssueWriteOp.Update, number: 1, assignee: "builder" });
    if (state !== IssueState.Open) {
      await w.call(ISSUE_WRITE, { op: IssueWriteOp.Update, number: 1, state: IssueState.InProgress });
    }
    if (state === IssueState.InReview) {
      await w.call(ISSUE_WRITE, { op: IssueWriteOp.Update, number: 1, state: IssueState.InReview });
    }
  }

  test.each([
    ["a session without the issue label", (w: World) => w.delegate, 1, IssueState.InReview],
    ["a label of another number", (w: World) => w.reviewer, 2, IssueState.InReview],
    ["the right label, issue not in review", (w: World) => w.reviewer, 1, IssueState.Open],
    ["a chat with no task", (w: World) => w.chat, 1, IssueState.InReview],
  ])("refused for %s", async (_name, who, number, state) => {
    const w = await world();
    await inState(w, state);
    expect(await w.call(ISSUE_REVIEW, { number, result: IssueReviewResult.Complete }, who(w))).toMatchObject({ kind: "failed", error: { code: AiErrorCode.IssueReviewRefused } });
  });

  test("complete closes the task as completed", async () => {
    const w = await world();
    await inState(w, IssueState.InReview);
    const issue = w.json(await w.call(ISSUE_REVIEW, { number: 1, result: IssueReviewResult.Complete }, w.reviewer)).issue;
    expect(issue).toMatchObject({ state: IssueState.Closed, close_reason: IssueCloseReason.Completed });
    expect((await w.uow.issues.getByNumber("default", w.project.id, 1))?.closedAt).not.toBeNull();
  });

  test("incomplete sends the task back to in_progress with the findings as a comment, assignee unchanged", async () => {
    const w = await world();
    await inState(w, IssueState.InReview);
    const issue = w.json(await w.call(ISSUE_REVIEW, { number: 1, result: IssueReviewResult.Incomplete, text: "the tests are missing" }, w.reviewer)).issue;
    expect(issue).toMatchObject({ state: IssueState.InProgress, assignee: "builder" });
    const stored = await w.uow.issues.getByNumber("default", w.project.id, 1);
    const events = await w.uow.issues.listEvents(stored!.id);
    expect(events.some((event) => JSON.stringify(event.data).includes("the tests are missing"))).toBe(true);
  });

  test("incomplete without text is invalid input", async () => {
    const w = await world();
    await inState(w, IssueState.InReview);
    expect(await w.call(ISSUE_REVIEW, { number: 1, result: IssueReviewResult.Incomplete }, w.reviewer)).toMatchObject({ kind: "failed", error: { code: "invalid_input" } });
  });

  test("the spec is listed and described", () => {
    expect(Object.keys(issueToolSpecs())).toEqual([...ISSUE_TOOL_NAMES]);
    expect(issueToolSpecs()[ISSUE_READ]?.tool.description).toBe(ISSUE_READ_DESCRIPTION);
    expect(issueToolSpecs()[ISSUE_REVIEW]?.tool.description).toBe(ISSUE_REVIEW_DESCRIPTION);
  });
});
