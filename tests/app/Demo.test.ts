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
  test("sessions.delegates carries agentState and mark_seen stamps viewedAt", async () => {
    const { client, newSession, say, follow } = setup();
    const sessionId = await newSession();
    await follow(sessionId, await say(sessionId, "delegate this"));
    const [child] = (await client.sessions.delegates({ sessionId })).items;
    expect(child).toBeDefined();
    expect(child!.viewedAt).toBeNull();
    const seen = await client.sessions.markSeen({ sessionId: child!.id });
    expect(seen.sessionId).toBe(child!.id);
    const [after] = (await client.sessions.delegates({ sessionId })).items;
    expect(after!.viewedAt).toBe(seen.viewedAt);
    expect(after!.agentState).not.toBe("done");
  });
});
