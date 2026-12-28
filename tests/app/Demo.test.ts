import { describe, expect, test } from "bun:test";

import { METHODS, toWire } from "@agent-harness/protocol";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { answerApproval } from "@agent-harness/app/features/approvals/Approvals";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import type { FeedLine, LiveTurn } from "@agent-harness/app/feed/Reducer";
import { viewOfTranscript } from "@agent-harness/app/feed/TurnView";


const setup = () => {
  const demo = createDemoBackend({ validate: true });
  const { client } = demo;
  const newSession = async () => (await client.sessions.create({ title: "t" })).session.id;
  const follow = async (sessionId: string, turnId: string, onLine: (live: LiveTurn) => Promise<void> | void = () => undefined): Promise<LiveTurn> => {
    let live = emptyLiveTurn("", turnId);
    for await (const line of client.turns.follow({ sessionId, turnId })) {
      live = reduceFeed(live, line as unknown as FeedLine);
      await onLine(live);
    }
    return live;
  };
  const say = async (sessionId: string, message: string) => {
    const started = await client.turns.start({ sessionId, message });
    return started.turn!.id;
  };
  return { demo, client, newSession, follow, say };
};

describe("demo backend: project Git history", () => {
  test.each([
    ["the project root", undefined],
    ["a task folder", "fix-1"],
  ])("projects.branches.history for %s answers the protocol shape", async (_name, workspace) => {
    const { client } = setup();
    const project = await client.projects.create({ name: "Shop", repos: [String.raw`C:\Work\shop-repo`] });
    if (workspace !== undefined) await client.projects.workspaces.create({ projectId: project.id, name: workspace });
    const history = await client.projects.branches.history({ projectId: project.id, ...(workspace === undefined ? {} : { workspace }) });
    const wire = toWire(METHODS["projects.branches.history"].result, history);
    expect(METHODS["projects.branches.history"].result.safeParse(wire).success).toBe(true);
    expect(history.repos).toHaveLength(1);
    expect(history.repos[0]!.commits[0]).toMatchObject({ subject: "Initialize workspace", parentIds: [] });
  });
});

describe("demo backend", () => {
  test("creating a session lists it with the chosen model label, newest first", async () => {
    const { client } = setup();
    const first = await client.sessions.create({ title: "one", labels: { model: "demo:fast" } });
    await client.sessions.create({ title: "two" });
    const list = await client.sessions.list({});
    expect(list.items.map((item) => item.title)).toEqual(["two", "one"]);
    expect(list.items[1]!.labels).toEqual({ model: "demo:fast" });
    expect((await client.models.list({})).items.slice(0, 2).map((item) => item.address)).toEqual(["demo:fast", "demo:careful"]);
    expect((await client.sessions.get({ sessionId: first.session.id })).turnCount).toBe(0);
  });

  test("a plain message streams to a final answer that the transcript then holds", async () => {
    const { client, newSession, follow, say } = setup();
    const sessionId = await newSession();
    const live = await follow(sessionId, await say(sessionId, "hello there"));
    expect(live).toMatchObject({ ended: true, state: "final_answer", textBlocks: {} });
    expect(live.parts).toEqual([{ kind: "text", text: "You said: hello there" }]);

    const transcript = await client.sessions.transcript({ sessionId });
    const view = viewOfTranscript(transcript.items[0]!);
    expect(view).toMatchObject({ userText: "hello there", state: "final_answer" });
    expect(view.parts).toEqual(live.parts);
    expect(view.answerMessageId).not.toBeNull();
  });

  test.each([
    ["approved", true, "succeeded", "Done: the note is saved."],
    ["denied", false, "denied", "Understood, I did not save the note."],
  ])("a write waits for approval and is %s through approvals.waiting and approvals.answer", async (_name, approved, status, answer) => {
    const { client, newSession, follow, say } = setup();
    const sessionId = await newSession();
    const turnId = await say(sessionId, "please approve this note");
    let asked = false;
    const live = await follow(sessionId, turnId, async (current) => {
      if (current.state === "awaiting_approval" && !asked) {
        asked = true;
        const waiting = (await client.approvals.waiting({})).items;
        expect(waiting).toHaveLength(1);
        expect(waiting[0]).toMatchObject({ sessionId, turnId, tool: "write_note", kind: "approval" });
        await answerApproval(client, { sessionId, askId: waiting[0]!.askId, approved, duration: "once" });
      }
    });
    expect(asked).toBe(true);
    expect(Object.values(live.tools)[0]).toMatchObject({ name: "write_note", status });
    expect(live.parts.filter((part) => part.kind === "text").at(-1)).toEqual({ kind: "text", text: answer });
    expect((await client.approvals.waiting({})).items).toEqual([]);
  });

  test("an unknown ask is refused with its code", async () => {
    const { client, newSession } = setup();
    const sessionId = await newSession();
    await expect(answerApproval(client, { sessionId, askId: "approve:nope", approved: true })).rejects.toMatchObject({ code: "ask_not_found" });
  });

  test("cancel ends a turn that waits for approval", async () => {
    const { client, newSession, follow, say } = setup();
    const sessionId = await newSession();
    const turnId = await say(sessionId, "approve and wait");
    const live = await follow(sessionId, turnId, async (current) => {
      if (current.state === "awaiting_approval" && !current.ended) {
        await client.turns.cancel({ sessionId, turnId });
      }
    });
    expect(live).toMatchObject({ ended: true, state: "canceled" });
    // The canceled decision resolves the held approval continuation (microtask):
    // it must not overwrite the terminal state back to running.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await client.turns.get({ sessionId, turnId })).turn.state).toBe("canceled");
  });

  test("regenerate runs the turn again on a new timeline, edit replaces the message, branch copies the turns up to the answer", async () => {
    const { client, newSession, follow, say } = setup();
    const sessionId = await newSession();
    const turnId = await say(sessionId, "first");
    await follow(sessionId, turnId);

    const again = await client.sessions.regenerate({ sessionId, turnId });
    await follow(sessionId, again.turn.id);
    const edited = await client.sessions.editAndRegenerate({ sessionId, turnId: again.turn.id, message: "second" });
    await follow(sessionId, edited.turn.id);
    const timelines = await client.sessions.timelines({ sessionId });
    expect(timelines.items).toHaveLength(3);
    const transcript = await client.sessions.transcript({ sessionId, timelineId: edited.timeline.id });
    expect(viewOfTranscript(transcript.items[0]!).userText).toBe("second");

    const answerId = viewOfTranscript(transcript.items[0]!).answerMessageId!;
    const branch = await client.sessions.branchFromMessage({ sessionId, messageId: answerId });
    expect(branch.copiedTurns).toBe(1);
    expect(branch.session.forkedFromSessionId).toBe(sessionId);
    expect((await client.sessions.transcript({ sessionId: branch.session.id })).items).toHaveLength(1);
  });

  test("regenerating a turn that is still running is refused", async () => {
    const { client, newSession, say } = setup();
    const sessionId = await newSession();
    const turnId = await say(sessionId, "approve this");
    await expect(client.sessions.regenerate({ sessionId, turnId })).rejects.toMatchObject({ code: "turn_in_flight" });
  });
});

describe("the seen marker", () => {
  test("sessions.subagents carries agentState and mark_seen stamps viewedAt", async () => {
    const { client, newSession, say, follow } = setup();
    const sessionId = await newSession();
    await follow(sessionId, await say(sessionId, "delegate this"));
    const [child] = (await client.sessions.subagents({ sessionId })).items;
    expect(child).toBeDefined();
    expect(child!.viewedAt).toBeNull();
    const seen = await client.sessions.markSeen({ sessionId: child!.id });
    expect(seen.sessionId).toBe(child!.id);
    const [after] = (await client.sessions.subagents({ sessionId })).items;
    expect(after!.viewedAt).toBe(seen.viewedAt);
    expect(after!.agentState).not.toBe("done");
  });
});

describe("demo backend: git.* working tree", () => {
  const target = (sessionId: string) => ({ sessionId });
  const withRepo = async () => {
    const { client } = setup();
    const project = await client.projects.create({ name: "Shop", repos: [String.raw`C:\Work\shop-repo`] });
    const session = (await client.sessions.create({ title: "In shop", project: project.id })).session.id;
    const repo = (await client.git.status({ target: target(session) })).repos[0]!;
    return { client, session, repo };
  };

  test("git.status answers the protocol shape and starts with staged, unstaged and untracked files", async () => {
    const { client, session, repo } = await withRepo();
    const result = await client.git.status({ target: target(session) });
    const wire = toWire(METHODS["git.status"].result, result);
    expect(METHODS["git.status"].result.safeParse(wire).success).toBe(true);
    expect(repo.files.map((file) => [file.path, file.stagedStatus, file.unstagedStatus])).toEqual([
      ["src/index.ts", null, "modified"], ["src/Feature.ts", "added", null], ["README.md", "modified", "modified"], ["notes/todo.md", null, "untracked"],
    ]);
  });

  test("stage, unstage, commit and discard mutate the tree; the diff and the message answer the protocol shape", async () => {
    const { client, session, repo } = await withRepo();
    const t = target(session);
    const staged = await client.git.stage({ target: t, repo: repo.path, paths: ["src/index.ts"] });
    expect(staged.files.find((file) => file.path === "src/index.ts")?.stagedStatus).toBe("modified");
    const unstaged = await client.git.unstage({ target: t, repo: repo.path, paths: ["src/index.ts"] });
    expect(unstaged.files.find((file) => file.path === "src/index.ts")?.stagedStatus).toBeNull();

    const diff = await client.git.diff({ target: t, repo: repo.path, scope: "all" });
    expect(METHODS["git.diff"].result.safeParse(toWire(METHODS["git.diff"].result, diff)).success).toBe(true);
    const message = await client.git.commitMessage({ target: t, repo: repo.path, scope: "staged" });
    expect(message.message.length).toBeGreaterThan(0);

    const committed = await client.git.commit({ target: t, repo: repo.path, message: "Add feature", stageAll: true });
    expect(METHODS["git.commit"].result.safeParse(toWire(METHODS["git.commit"].result, committed)).success).toBe(true);
    expect(committed.status.files).toEqual([]);
    await expect(client.git.commit({ target: t, repo: repo.path, message: "again" })).rejects.toMatchObject({ code: "nothing_to_commit" });
  });

  test("a turn that runs refuses a mutation with turn_in_progress", async () => {
    const { client, session, repo } = await withRepo();
    const started = await client.turns.start({ sessionId: session, message: "hello" });
    expect(started.turn).toBeDefined();
    await expect(client.git.stage({ target: target(session), repo: repo.path })).rejects.toMatchObject({ code: "turn_in_progress" });
  });

  test("git.branches.create switches the branch", async () => {
    const { client, session, repo } = await withRepo();
    const created = await client.git.branches.create({ target: target(session), repo: repo.path, name: "feat/new" });
    expect(created.branch).toBe("feat/new");
    await expect(client.git.branches.create({ target: target(session), repo: repo.path, name: "bad..name" })).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("demo backend: git.pr.* pull requests", () => {
  const t = (sessionId: string) => ({ sessionId });
  const withRepo = async (path = String.raw`C:\Work\shop-repo`) => {
    const { client } = setup();
    const project = await client.projects.create({ name: "Shop", repos: [path] });
    const session = (await client.sessions.create({ title: "In shop", project: project.id })).session.id;
    const repo = (await client.git.status({ target: t(session) })).repos[0]!;
    return { client, target: t(session), repo: repo.path, branch: repo.branch };
  };
  const open = async () => {
    const world = await withRepo();
    const current = await world.client.git.pr.current({ target: world.target, repo: world.repo });
    if (current.status !== "ok") throw new Error(`no pull request: ${current.status} on ${world.branch}`);
    return { ...world, pr: current.pr };
  };
  const valid = (method: "git.pr.current" | "git.pr.detail" | "git.pr.checks" | "git.pr.comments" | "git.pr.create", value: unknown): boolean =>
    METHODS[method].result.safeParse(toWire(METHODS[method].result, value)).success;

  test("current, checks and comments answer the protocol shape: #1562, linked issues, about 35 checks, human and bot threads", async () => {
    const { client, target, repo, pr } = await open();
    expect(valid("git.pr.current", { status: "ok", pr })).toBe(true);
    expect([pr.number, pr.mergeStateStatus, pr.linkedIssues.map((one) => one.number)]).toEqual([1562, "BEHIND", [41, 37]]);
    const checks = await client.git.pr.checks({ target, repo, prNumber: pr.number });
    expect(valid("git.pr.checks", checks)).toBe(true);
    expect([checks.checks.length, pr.counts.failing, pr.counts.pending]).toEqual([35, 2, 1]);
    const comments = await client.git.pr.comments({ target, repo, prNumber: pr.number });
    expect(valid("git.pr.comments", comments)).toBe(true);
    expect(comments.threads.some((thread) => thread.comments.some((one) => one.isBot))).toBe(true);
    expect(comments.threads.some((thread) => thread.isResolved)).toBe(true);
    expect(comments.threads.some((thread) => thread.isOutdated)).toBe(true);
    expect(comments.threads.some((thread) => thread.path === "src/index.ts" && thread.line === 12)).toBe(true);
  });

  test("detail is the slim current pull request with the full counts, the checks and the threads", async () => {
    const { client, target, repo, pr } = await open();
    const detail = await client.git.pr.detail({ target, repo, prNumber: pr.number });
    expect(valid("git.pr.detail", detail)).toBe(true);
    expect(pr.counts).toMatchObject({ unresolvedThreads: 0, totalComments: 0, humanComments: 0, botComments: 0 });
    expect({ ...detail.pr, counts: undefined }).toEqual({ ...pr, counts: undefined });
    expect(detail.checks).toEqual((await client.git.pr.checks({ target, repo, prNumber: pr.number })).checks);
    expect(detail.threads).toEqual((await client.git.pr.comments({ target, repo, prNumber: pr.number })).threads);
    expect(detail.pr.counts).toMatchObject({ failing: pr.counts.failing, unresolvedThreads: 2 });
    expect(detail.pr.counts.totalComments).toBeGreaterThan(0);
  });

  test("update_branch makes the pull request CLEAN, comment and resolve_thread change the threads, merge sets MERGED", async () => {
    const { client, target, repo, pr } = await open();
    const call = { target, repo, prNumber: pr.number };
    await client.git.pr.updateBranch(call);
    await client.git.pr.comment({ ...call, body: "A reply", replyToThreadId: "thread-1" });
    await client.git.pr.comment({ ...call, body: "A new comment" });
    await client.git.pr.resolveThread({ ...call, threadId: "thread-1", resolved: true });
    const threads = (await client.git.pr.comments(call)).threads;
    expect(threads.find((thread) => thread.id === "thread-1")).toMatchObject({ isResolved: true });
    expect(threads.find((thread) => thread.id === "thread-1")!.comments.length).toBe(3);
    const refreshed = await client.git.pr.current({ target, repo });
    expect(refreshed.status === "ok" && refreshed.pr.mergeStateStatus).toBe("CLEAN");
    await client.git.pr.merge({ ...call, method: "squash" });
    const merged = await client.git.pr.current({ target, repo });
    expect(merged.status === "ok" && merged.pr.state).toBe("MERGED");
    await expect(client.git.pr.merge({ ...call, method: "merge" })).rejects.toMatchObject({ code: "git_failed" });
  });

  test("a repo folder that ends with -noforge-repo is unavailable (no_remote)", async () => {
    const { client, target, repo } = await withRepo(String.raw`C:\Work\shop-noforge-repo`);
    expect(await client.git.pr.current({ target, repo })).toMatchObject({ status: "unavailable", reason: "no_remote" });
  });

  test("a repo folder that ends with -nopr-repo has none, and create opens a pull request", async () => {
    const { client, target, repo } = await withRepo(String.raw`C:\Work\shop-nopr-repo`);
    expect(await client.git.pr.current({ target, repo })).toMatchObject({ status: "none", defaultBranch: "main" });
    const created = await client.git.pr.create({ target, repo, title: "New", body: "b", draft: true });
    expect(valid("git.pr.create", created)).toBe(true);
    expect(await client.git.pr.current({ target, repo })).toMatchObject({ status: "ok", pr: { title: "New", state: "DRAFT" } });
  });

  test("a turn that runs refuses merge with turn_in_progress", async () => {
    const { client, target, repo, pr } = await open();
    await client.turns.start({ sessionId: target.sessionId, message: "hello" });
    await expect(client.git.pr.merge({ target, repo, prNumber: pr.number, method: "merge" })).rejects.toMatchObject({ code: "turn_in_progress" });
  });
});

describe("demo backend: git.issues.* issues", () => {
  const t = (sessionId: string) => ({ sessionId });
  const withRepo = async (path = String.raw`C:\Work\shop-repo`) => {
    const { client } = setup();
    const project = await client.projects.create({ name: "Shop", repos: [path] });
    const session = (await client.sessions.create({ title: "In shop", project: project.id })).session.id;
    const repo = (await client.git.status({ target: t(session) })).repos[0]!;
    return { client, target: t(session), repo: repo.path };
  };
  const valid = (method: "git.issues.list" | "git.issues.get" | "git.issues.comments", value: unknown): boolean =>
    METHODS[method].result.safeParse(toWire(METHODS[method].result, value)).success;
  const listOf = async (extra: Record<string, unknown> = {}) => {
    const { client, target, repo } = await withRepo();
    const result = await client.git.issues.list({ target, repo, ...extra });
    if (result.status !== "ok") throw new Error("unavailable");
    return { client, target, repo, result };
  };

  test("the default page is the open issues, newest update first, with total, capabilities and source", async () => {
    const { result } = await listOf();
    expect(valid("git.issues.list", result)).toBe(true);
    expect(result.items.length).toBe(result.total ?? -1);
    expect(result.items.every((one) => one.state === "open")).toBe(true);
    expect(result.items.map((one) => one.updatedAt)).toEqual(result.items.map((one) => one.updatedAt).sort().reverse());
    expect(result.capabilities).toMatchObject({ issueSearch: true, issueComment: false });
    expect(result.source).toEqual({ provider: "github", host: "github.example", project: "demo/app" });
  });

  const FILTERS: [string, Record<string, unknown>, (issue: Awaited<ReturnType<typeof listOf>>["result"]["items"][number]) => boolean][] = [
    ["state closed", { state: "closed" }, (one) => one.state === "closed"],
    ["label", { labels: ["perf"] }, (one) => one.labels.includes("perf")],
    ["two labels", { labels: ["perf", "bug"] }, (one) => one.labels.includes("perf") && one.labels.includes("bug")],
    ["assignee", { assignee: "demo-dev" }, (one) => one.assignees.includes("demo-dev")],
    ["author", { author: "eli-ux" }, (one) => one.author === "eli-ux"],
    ["text in the title", { query: "SEARCH" }, (one) => /search/i.test(one.title)],
  ];
  test.each(FILTERS)("filter: %s", async (_name, extra, holds) => {
    const { result } = await listOf({ state: "open", ...extra });
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items.every(holds)).toBe(true);
  });

  test("text also matches the body, and all states include closed ones", async () => {
    expect((await listOf({ query: "flashes white" })).result.items.length).toBeGreaterThan(0);
    const all = (await listOf({ state: "all" })).result;
    expect(all.total).toBe(28);
    expect(new Set(all.items.map((one) => one.state))).toEqual(new Set(["open", "closed"]));
  });

  test("sort by comments puts the issue with most comments first; created sorts by creation", async () => {
    const byComments = (await listOf({ sort: "comments" })).result.items;
    expect(byComments[0]!.ref.key).toBe("#1519");
    const counts = byComments.map((one) => one.commentCount);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
  });

  test("a cursor visits every issue once and next_cursor ends the paging", async () => {
    const { client, target, repo } = await withRepo();
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 20; pages += 1) {
      const page = await client.git.issues.list({ target, repo, state: "all", limit: 10, ...(cursor === undefined ? {} : { cursor }) });
      if (page.status !== "ok") throw new Error("unavailable");
      seen.push(...page.items.map((one) => one.ref.id));
      cursor = page.nextCursor;
      if (cursor === undefined) break;
    }
    expect(seen.length).toBe(28);
    expect(new Set(seen).size).toBe(28);
    await expect(client.git.issues.list({ target, repo, cursor: "not-base64!" })).rejects.toMatchObject({ code: "invalid_input" });
  });

  test("get answers the detail (valid), an unknown issue is invalid_input", async () => {
    const { client, target, repo } = await withRepo();
    const ref = { provider: "github" as const, id: "1512", key: "#1512" };
    const detail = await client.git.issues.get({ target, repo, ref });
    expect(valid("git.issues.get", detail)).toBe(true);
    expect(detail).toMatchObject({ title: "Search is slow in large projects", milestone: "v1.4", commentCount: 6 });
    expect(detail.body.length).toBeGreaterThan(300);
    await expect(client.git.issues.get({ target, repo, ref: { ...ref, id: "9999", key: "#9999" } })).rejects.toMatchObject({ code: "invalid_input" });
  });

  test("comments page by 3 and carry bots", async () => {
    const { client, target, repo } = await withRepo();
    const ref = { provider: "github" as const, id: "1512", key: "#1512" };
    const first = await client.git.issues.comments({ target, repo, ref });
    expect(valid("git.issues.comments", first)).toBe(true);
    expect(first.items.length).toBe(3);
    expect(first.items[0]).toMatchObject({ author: "dependabot[bot]", isBot: true });
    const second = await client.git.issues.comments({ target, repo, ref, cursor: first.nextCursor! });
    expect(second.items.length).toBe(3);
    expect(second.nextCursor).toBeUndefined();
  });

  test("a repo folder that ends with -noforge-repo is unavailable as a value; a foreign repo is refused", async () => {
    const { client, target, repo } = await withRepo(String.raw`C:\Work\shop-noforge-repo`);
    expect(await client.git.issues.list({ target, repo })).toMatchObject({ status: "unavailable", reason: "no_remote" });
    await expect(client.git.issues.list({ target, repo: "elsewhere" })).rejects.toMatchObject({ code: "invalid_input" });
  });

  test("the issues the demo pull request links to exist", async () => {
    const { client, target, repo } = await withRepo();
    const current = await client.git.pr.current({ target, repo });
    if (current.status !== "ok") throw new Error("no pull request");
    for (const linked of current.pr.linkedIssues) {
      const detail = await client.git.issues.get({ target, repo, ref: { provider: "github", id: String(linked.number), key: `#${linked.number}` } });
      expect(detail.url).toBe(linked.url);
    }
  });
});
