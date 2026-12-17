import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseAgentYaml } from "@agent-harness/core";
import { AiErrorCode, ISSUE_LIMITS, ISSUE_READ, ISSUE_TOOL_NAMES, ISSUE_WRITE, IssueLinkRole, IssueState, IssueWriteOp } from "@agent-harness/core";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { issueTools } from "@agent-harness/sessions/IssueTools";
import { newProject, newSessionProject } from "@agent-harness/sessions/records/index";
import { fresh, seedSession, seedTurn } from "../db/support";

// The two issue tools (issue_read, issue_write with an op) as a model calls them: on the board of the chat the call runs in, through the same service as the host.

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
  return { call, json, chat, delegate, bare, project, uow: made.uow };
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
  test.each(["orchestrator", "builder", "reviewer"])("%s lists the issue tools", (name) => {
    expect(tools(name)).toEqual(expect.arrayContaining([...ISSUE_TOOL_NAMES]));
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
