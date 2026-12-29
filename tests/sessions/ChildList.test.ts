import { describe, expect, test } from "bun:test";

import { agoText, childListText, listRunningChildren } from "../../packages/sessions/src/RunningChildren";
import { AgentSessionState } from "../../packages/sessions/src/AgentSessionState";
import { assignmentQuestionOrigin, assignmentResultOrigin, RequestEventKind, SessionState, SessionTurnState, newSessionRequest, originOption, TRUSTED_ORIGIN } from "@agent-harness/sessions/records/index";
import { fresh, seedSession, seedTurn, userMessage } from "../db/support";

const now = new Date("2026-12-22T12:00:00Z");
const at = (seconds: number): Date => new Date(now.getTime() - seconds * 1000);

describe("agoText", () => {
  test.each([
    [null, "start time unknown"],
    [at(5), "started just now"],
    [at(26 * 60), "started 26m ago"],
    [at(3 * 3600), "started 3h ago"],
    [at(2 * 86400), "started 2d ago"],
    [at(-30), "started just now"],
  ])("%p reads %p", (from, text) => {
    expect(agoText(from, now)).toBe(text);
  });
});

describe("childListText", () => {
  test("a count, then one line a sub-agent, with the job when there is one", () => {
    const text = childListText(
      [
        { sessionId: "s1", agent: "general-purpose", state: AgentSessionState.Working, startedAt: at(26 * 60), jobId: "j_1" },
        { sessionId: "s2", agent: "reviewer", state: AgentSessionState.Working, startedAt: at(13 * 60) },
      ],
      now,
    );
    expect(text).toBe(
      ["Sub-agents (2):", "  s1  ·  general-purpose  ·  working  ·  started 26m ago  ·  job j_1", "  s2  ·  reviewer  ·  working  ·  started 13m ago"].join("\n"),
    );
  });

  test("none running says so", () => {
    expect(childListText([], now)).toBe("Sub-agents (0): none running or with queued messages.");
  });
});

async function childWorld(state: SessionTurnState | null = SessionTurnState.FinalAnswer, sessionState: SessionState = SessionState.Active) {
  const { uow } = fresh();
  const parent = await seedSession(uow);
  const child = await seedSession(uow, { parentSessionId: parent.session.id, agentRef: "builder", state: sessionState });
  if (state !== null) await seedTurn(uow, child.session, child.timeline, 1, { state, startedAt: at(60) });
  const queue = async (question = false, sessionId = child.session.id) => {
    const origin = question
      ? assignmentQuestionOrigin({ ...child.session, id: sessionId }, null)
      : assignmentResultOrigin({ ...child.session, id: sessionId }, "follow-up-turn");
    const request = newSessionRequest({
      sessionId: parent.session.id, seq: await uow.requests.nextSeq(parent.session.id),
      authorId: "ann", content: userMessage("reply", "done"),
      options: { [TRUSTED_ORIGIN]: originOption(origin) },
    });
    await uow.requests.add(request);
    await uow.commit();
    return request;
  };
  await uow.commit();
  return { uow, parent, child, queue, list: () => listRunningChildren(uow, parent.session.id) };
}

describe("children with queued messages for their parent", () => {
  test.each([
    [SessionTurnState.FinalAnswer, AgentSessionState.Done],
    [SessionTurnState.Failed, AgentSessionState.Failed],
    [SessionTurnState.Canceled, AgentSessionState.Stopped],
    [null, AgentSessionState.Idle],
  ])("%s stays listed with its actual state", async (state, expected) => {
    const w = await childWorld(state);
    try {
      await w.queue();
      expect(await w.list()).toMatchObject([{ sessionId: w.child.session.id, state: expected, queuedMessages: 1 }]);
    } finally { await w.uow[Symbol.asyncDispose](); }
  });

  test.each([SessionState.Closed, SessionState.Suspended])("%s children can still have queued replies", async state => {
    const w = await childWorld(SessionTurnState.FinalAnswer, state);
    try {
      await w.queue();
      expect(await w.list()).toHaveLength(1);
    } finally { await w.uow[Symbol.asyncDispose](); }
  });

  test("groups a reply and a question from the same child into one row", async () => {
    const w = await childWorld(SessionTurnState.Running);
    try {
      await w.queue();
      await w.queue(true);
      expect(await w.list()).toMatchObject([{ state: AgentSessionState.Working, queuedMessages: 2 }]);
    } finally { await w.uow[Symbol.asyncDispose](); }
  });

  test.each(Object.values(RequestEventKind))("%s removes the finished child when its last queued message leaves", async event => {
    const w = await childWorld();
    try {
      const request = await w.queue();
      await w.uow.requests.move(request, event);
      await w.uow.commit();
      expect(await w.list()).toEqual([]);
    } finally { await w.uow[Symbol.asyncDispose](); }
  });

  test("does not list a finished child for another session's message or untrusted text", async () => {
    const w = await childWorld();
    try {
      await w.queue(false, "another-child");
      await w.uow.requests.add(newSessionRequest({
        sessionId: w.parent.session.id, seq: await w.uow.requests.nextSeq(w.parent.session.id),
        authorId: "ann", content: userMessage("untrusted", w.child.session.id),
      }));
      await w.uow.commit();
      expect(await w.list()).toEqual([]);
    } finally { await w.uow[Symbol.asyncDispose](); }
  });

  test("working children remain listed without queued messages", async () => {
    const w = await childWorld(SessionTurnState.Pending);
    try {
      expect(await w.list()).toMatchObject([{ state: AgentSessionState.Working }]);
    } finally { await w.uow[Symbol.asyncDispose](); }
  });

  test.each([1, 2])("renders %s queued messages alongside the finished state", queuedMessages => {
    expect(childListText([{ sessionId: "s1", agent: "builder", state: AgentSessionState.Done, startedAt: at(60), queuedMessages }], now))
      .toContain(`done  ·  started 1m ago  ·  ${queuedMessages} queued message${queuedMessages === 1 ? "" : "s"}`);
  });
});
