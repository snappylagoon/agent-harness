import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiErrorCode, ISSUE_READ, ISSUE_REVIEW, ISSUE_WRITE, IssueCloseReason, IssueEventKind, IssueLinkRole, IssueState } from "@agent-harness/core";
import { IssueService } from "@agent-harness/sessions/services/Issues";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { createHost } from "@agent-harness/host";
import { UiContributionsResult } from "@agent-harness/protocol/wire";
import type { IHost } from "@agent-harness/host";


const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open() {
  const dir = mkdtempSync(join(tmpdir(), "host-iss-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "task-board", module: "@agent-harness/plugin-task-board/TaskBoard" },
    ] as never,
    projects: join(dir, "projects"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  const projectId = (await host.createProject({ caller: ann, name: "Board" })).project.id;
  return { host, projectId };
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

describe("the board of a project and of a chat", () => {
  test("a chat's board is a subset of the project's; filters narrow it", async () => {
    const { host, projectId } = await open();
    const { session } = await host.createSession({ caller: ann, project: projectId });
    const onProject = await host.createIssue({ caller: ann, projectId, title: "On the project", labels: ["b"] });
    const onChat = await host.createIssue({ caller: ann, sessionId: session.id, title: "On the chat", labels: ["a"] });
    expect(onChat.issue).toMatchObject({ projectId, sessionId: session.id, number: 2, state: IssueState.Open });

    const board = (await host.listIssues({ caller: ann, projectId })).map((one) => one.issue.id);
    const chat = (await host.listIssues({ caller: ann, sessionId: session.id })).map((one) => one.issue.id);
    expect(board).toEqual([onProject.issue.id, onChat.issue.id]);
    expect(chat).toEqual([onChat.issue.id]);
    expect((await host.listIssues({ caller: ann, projectId, label: "b" })).map((one) => one.issue.id)).toEqual([onProject.issue.id]);
    expect(await host.listIssues({ caller: ann, projectId, state: IssueState.Closed })).toEqual([]);
  });

  test("another caller does not see the project's issues", async () => {
    const { host, projectId } = await open();
    const made = await host.createIssue({ caller: ann, projectId, title: "Private" });
    await expect(host.getIssue({ caller: bob, issueId: made.issue.id })).rejects.toMatchObject({ code: "issue_not_found" });
    await expect(host.listIssues({ caller: bob, projectId })).rejects.toMatchObject({ code: "project_not_found" });
  });
});

describe("a change of an issue", () => {
  test("a state that is not a transition is issue_transition_invalid; closing needs a reason", async () => {
    const { host, projectId } = await open();
    const { issue } = await host.createIssue({ caller: ann, projectId, title: "Work" });
    await expect(host.updateIssue({ caller: ann, issueId: issue.id, state: IssueState.Open })).resolves.toMatchObject({ issue: { state: IssueState.Open } });
    await expect(host.updateIssue({ caller: ann, issueId: issue.id, state: IssueState.Closed })).rejects.toMatchObject({ code: "issue_invalid" });
    const closed = await host.updateIssue({ caller: ann, issueId: issue.id, state: IssueState.Closed, closeReason: IssueCloseReason.Completed });
    expect(closed.issue).toMatchObject({ state: IssueState.Closed, closeReason: IssueCloseReason.Completed });
    await expect(host.updateIssue({ caller: ann, issueId: issue.id, state: IssueState.InReview })).rejects.toMatchObject({ code: "issue_transition_invalid" });
  });

  test("a write over a copy that is out of date is issue_conflict", async () => {
    const { host, projectId } = await open();
    const { issue } = await host.createIssue({ caller: ann, projectId, title: "Race" });
    await host.updateIssue({ caller: ann, issueId: issue.id, title: "First" });
    await expect(host.updateIssue({ caller: ann, issueId: issue.id, title: "Second", expectedUpdatedAt: issue.updatedAt })).rejects.toMatchObject({ code: "issue_conflict" });
  });

  test("comments and changes are in the log, oldest first", async () => {
    const { host, projectId } = await open();
    const { issue } = await host.createIssue({ caller: ann, projectId, title: "Log" });
    await host.commentIssue({ caller: ann, issueId: issue.id, text: "first" });
    await host.updateIssue({ caller: ann, issueId: issue.id, state: IssueState.InProgress });
    await host.commentIssue({ caller: ann, issueId: issue.id, text: "second" });
    const events = await host.listIssueEvents({ caller: ann, issueId: issue.id });
    expect(events.map((one) => one.kind)).toEqual([IssueEventKind.Created, IssueEventKind.Commented, IssueEventKind.StateChanged, IssueEventKind.Commented]);
    expect(events.map((one) => one.seq)).toEqual([1, 2, 3, 4]);
  });
});

describe("the links of an issue", () => {
  test("an old issue has none; a link comes back with the issue; its bus event has no session id", async () => {
    const { host, projectId } = await open();
    const { issue } = await host.createIssue({ caller: ann, projectId, title: "Work" });
    expect((await host.getIssue({ caller: ann, issueId: issue.id })).links).toEqual([]);

    const service = (env: { uow: never }) => new IssueService({ uow: env.uow, access: liveAccess(host.kernel.root), tenant: host.tenant });
    await host.withEnv((env) => service(env as never).link(ann, issue.id, { role: IssueLinkRole.Worker, sessionId: "ses_w", turnId: "trn_w", jobId: "job_1", agentRef: "builder" }));

    const got = await host.getIssue({ caller: ann, issueId: issue.id });
    expect(got.links).toMatchObject([{ role: "worker", sessionId: "ses_w", turnId: "trn_w", jobId: "job_1", agentRef: "builder" }]);
    expect((await host.listIssues({ caller: ann, projectId }))[0]!.links).toHaveLength(1);

    const logged = await host.withEnv(async (env) => await (env.uow as unknown as { eventLog: { read(a: number, l: number): Promise<{ type: string; data: Record<string, unknown> }[]> } }).eventLog.read(0, 100));
    const linked = logged.filter((one) => one.data["kind"] === IssueEventKind.Linked);
    expect(linked).toHaveLength(1);
    expect(linked[0]!.data).toMatchObject({ change: IssueEventKind.Linked, issue_id: issue.id });
    expect(JSON.stringify(linked[0]!.data)).not.toContain("ses_w");
  });

  test("the bundled Tasks pane has a valid UI contribution", async () => {
    const { host } = await open();
    const view = UiContributionsResult.parse(host.listUi(() => true));
    expect(view.items.find(({ id }) => id === "task-board/tasks")?.module).toMatchObject({
      plugin: "task-board",
      file: "dist/index.js",
      scope: ["issues:read", "issues:write", "sessions:read"],
    });
  });

  test("disabling task-board removes its surfaces while preserving tasks and restoring them on re-enable", async () => {
    const { host, projectId } = await open();
    const { issue } = await host.createIssue({ caller: ann, projectId, title: "Persist across disable" });
    expect(host.kernel.root.tools.ids()).toEqual(expect.arrayContaining([ISSUE_READ, ISSUE_WRITE, ISSUE_REVIEW]));
    expect(host.kernel.root.get("taskBoard")).toBeDefined();

    await host.kernel.replace("task-board", { enabled: false });
    expect(host.kernel.root.get("taskBoard")).toBeUndefined();
    expect(host.kernel.root.tools.ids()).not.toContain(ISSUE_READ);
    expect(host.kernel.root.tools.ids()).not.toContain(ISSUE_WRITE);
    expect(host.kernel.root.tools.ids()).not.toContain(ISSUE_REVIEW);
    await expect(host.listIssues({ caller: ann, projectId })).rejects.toMatchObject({ code: AiErrorCode.PluginDisabled });

    await host.kernel.replace("task-board", { enabled: true });
    expect(host.kernel.root.get("taskBoard")).toBeDefined();
    expect(host.kernel.root.tools.ids()).toEqual(expect.arrayContaining([ISSUE_READ, ISSUE_WRITE, ISSUE_REVIEW]));
    const restored = await host.listIssues({ caller: ann, projectId });
    expect(restored.map((one) => one.issue.id)).toEqual([issue.id]);
  });
});
