import { describe, expect, test } from "bun:test";

import { OwnerOnly } from "@agent-harness/sessions/Access";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { type Session, SessionApprovalState, SessionTurnState, newSessionApprovalAsk } from "@agent-harness/sessions/records/index";
import { answerApproval, cancelApprovalsOf, expireApprovals, listPendingApprovals } from "@agent-harness/sessions/services/SessionApprovals";
import { listSubAgents } from "@agent-harness/sessions/services/SessionSubAgents";
import { requestCancel } from "@agent-harness/sessions/services/SessionCancel";
import {
  ScriptedGenerator,
  ann,
  answer,
  bob,
  childrenOf,
  delegateAgent,
  escalationWorld,
  leadCalling,
  noteTool,
  pendingAt,
  threeLevels,
  toolCall,
  turnOf,
  until,
  waitPending,
  waitTurn,
  writer,
} from "./ApprovalEscalationSupport";

const carol = AiCallerSchema.parse({ id: "carol" });

async function askStateOf(world: Awaited<ReturnType<typeof escalationWorld>>, id: string): Promise<string | null> {
  const found = await world.other.uow.approvalAsks.get(id);
  await world.other.uow.commit();
  return found === null ? null : found.state;
}

describe("a background sub-agent", () => {
  test("its ask waits at the origin after the lead's turn ended, and answering it lets the child finish", async () => {
    const lead = new ScriptedGenerator(toolCall("slowpoke", { input: { task: "write it" } }), answer("started it"), answer("noted"));
    const world = await escalationWorld({
      lead,
      delegates: (saved) => [{ ...writer("slowpoke", "late", saved), background: true }],
    });
    const out = await world.run();
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);

    const [ask] = await waitPending(world, world.rootId);
    expect(ask).toMatchObject({ tool: "save_note", input: { text: "late" } });
    const child = (await childrenOf(world, world.rootId))[0]!;
    expect(ask!.raisedSessionId).toBe(child.id);
    expect(world.saved).toEqual([]);

    await answerApproval(world.other, { caller: ann, sessionId: world.rootId, askId: ask!.askId, approved: true });
    expect(await waitTurn(world, child, [SessionTurnState.FinalAnswer, SessionTurnState.Canceled, SessionTurnState.Failed])).toBe(
      SessionTurnState.FinalAnswer,
    );
    expect(world.saved).toEqual(["late"]);
  });
});

describe("a sub-agent that waits for a person", () => {
  test("is listed with the ask it holds and a turn that is not over, then without it once answered", async () => {
    const lead = new ScriptedGenerator(toolCall("slowpoke", { input: { task: "write it" } }), answer("started it"), answer("noted"));
    const world = await escalationWorld({ lead, delegates: (saved) => [{ ...writer("slowpoke", "late", saved), background: true }] });
    await world.run();
    const [ask] = await waitPending(world, world.rootId);
    const waiting = async () => (await listSubAgents(world.other, { caller: ann, sessionId: world.rootId }))[0]!;
    const held = await waiting();
    await world.other.uow.commit();
    expect([held.turnState, held.pendingApprovals]).toEqual([SessionTurnState.AwaitingApproval, 1]);

    await answerApproval(world.other, { caller: ann, sessionId: world.rootId, askId: ask!.askId, approved: true });
    await until(async () => {
      const now = await waiting();
      await world.other.uow.commit();
      return now.turnState === SessionTurnState.FinalAnswer && now.pendingApprovals === 0;
    });
  });
});

describe("two answerers", () => {
  test("one answer is recorded, the other gets not_pending, and the run goes by the winner", async () => {
    const world = await escalationWorld({ lead: leadCalling("middle"), delegates: threeLevels("raced") });
    const run = world.run();
    const [ask] = await waitPending(world, world.rootId);
    const second = world.another();
    const settled = await Promise.allSettled([
      answerApproval(world.other, { caller: ann, sessionId: world.rootId, askId: ask!.askId, approved: true }),
      answerApproval(second, { caller: ann, sessionId: world.rootId, askId: ask!.askId, approved: false, reason: "no" }),
    ]);
    const won = settled.filter((one) => one.status === "fulfilled");
    const lost = settled.filter((one) => one.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0] as PromiseRejectedResult).reason).toMatchObject({ code: "not_pending" });

    const winner = (won[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof answerApproval>>>).value;
    await run;
    expect(world.saved).toEqual(winner.answer.approved === true ? ["raced"] : []);
    const stored = await world.other.uow.approvalAsks.get(ask!.id);
    await world.other.uow.commit();
    expect(stored).toMatchObject({ state: "answered", answeredBy: "ann" });
  });
});

describe("who may see and answer", () => {
  test("a stranger can neither list nor answer; a person who may run the root answers without rights on the child", async () => {
    let rootId = "";
    class RootRunner extends OwnerOnly {
      override canView(caller: AiCallerLike, session: Session): boolean {
        return super.canView(caller, session) || (caller.id === "carol" && session.id === rootId);
      }

      override canRun(caller: AiCallerLike, session: Session): boolean {
        return super.canRun(caller, session) || (caller.id === "carol" && session.id === rootId);
      }
    }
    type AiCallerLike = Parameters<OwnerOnly["canView"]>[0];
    const world = await escalationWorld({ lead: leadCalling("middle"), delegates: threeLevels("carol"), access: new RootRunner() });
    rootId = world.rootId;
    const run = world.run();
    const [ask] = await waitPending(world, world.rootId);
    const middle = (await childrenOf(world, world.rootId))[0]!;

    for (const sessionId of [world.rootId, middle.id]) {
      await expect(listPendingApprovals(world.other, { caller: bob, sessionId })).rejects.toMatchObject({ code: "session_not_found" });
      await world.other.uow.commit();
      await expect(
        answerApproval(world.other, { caller: bob, sessionId, askId: ask!.askId, approved: true }),
      ).rejects.toMatchObject({ code: "session_not_found" });
      await world.other.uow.commit();
    }
    expect(await askStateOf(world, ask!.id)).toBe("pending");

    expect((await pendingAt(world, world.rootId, carol)).map((one) => one.id)).toEqual([ask!.id]);
    await expect(answerApproval(world.other, { caller: carol, sessionId: middle.id, askId: ask!.askId, approved: true })).rejects.toMatchObject({
      code: "session_forbidden",
    });
    await world.other.uow.commit();
    const answered = await answerApproval(world.other, { caller: carol, sessionId: world.rootId, askId: ask!.askId, approved: true });
    expect(answered.ask.answeredBy).toBe("carol");
    expect((await run).turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(world.saved).toEqual(["carol"]);
  });
});

describe("cancelling what asked", () => {
  test("stopping the lead cancels the child's pending ask", async () => {
    const world = await escalationWorld({ lead: leadCalling("scribe"), delegates: (saved) => [writer("scribe", "never", saved)] });
    const { done, run } = world.start();
    const [ask] = await waitPending(world, world.rootId);
    await run.cancel("stop");
    const out = await done;
    expect(out.turn.state).toBe(SessionTurnState.Canceled);
    await until(async () => (await askStateOf(world, ask!.id)) === "canceled");
    expect(await pendingAt(world, world.rootId)).toEqual([]);
    const child = (await childrenOf(world, world.rootId))[0]!;
    expect(await waitTurn(world, child, [SessionTurnState.Canceled])).toBe(SessionTurnState.Canceled);
    expect(world.saved).toEqual([]);
  });

  test("cancelling the child's turn from another process cancels its ask, and the lead's call fails", async () => {
    const world = await escalationWorld({ lead: leadCalling("scribe"), delegates: (saved) => [writer("scribe", "never", saved)] });
    const run = world.run();
    const [ask] = await waitPending(world, world.rootId);
    const child = (await childrenOf(world, world.rootId))[0]!;
    await requestCancel(world.other, { caller: ann, sessionId: child.id, reason: "enough" });
    await world.other.uow.commit();
    const out = await run;
    expect(await waitTurn(world, child, [SessionTurnState.Canceled])).toBe(SessionTurnState.Canceled);
    await until(async () => (await askStateOf(world, ask!.id)) === "canceled");
    const calls = await world.other.uow.toolCalls.ofTurn(out.turn.id);
    await world.other.uow.commit();
    expect(calls.find((row) => row.call.name === "scribe")?.call.state).toBe("failed");
    expect(world.saved).toEqual([]);
  });

  test("cancelApprovalsOf cancels what is pending for a session, once", async () => {
    const world = await escalationWorld({ lead: leadCalling("scribe"), delegates: (saved) => [writer("scribe", "never", saved)] });
    const { done, run } = world.start();
    const [ask] = await waitPending(world, world.rootId);
    const canceled = await cancelApprovalsOf(world.other, ask!.raisedSessionId);
    await world.other.uow.commit();
    expect(canceled).toEqual([ask!.id]);
    expect(await cancelApprovalsOf(world.other, ask!.raisedSessionId)).toEqual([]);
    await world.other.uow.commit();
    await done;
    await run.cancel("done");
    expect(world.saved).toEqual([]);
  });
});

describe("expiry", () => {
  const patient = (saved: string[]) => [
    {
      name: "scribe",
      description: "Saves notes.",
      agent: delegateAgent("scribe", new ScriptedGenerator(toolCall("save_note", { input: { text: "late" } }), answer("proceeded differently")), {
        tools: [noteTool(saved)],
        settings: { approvals: { approvalTimeout: null } },
      }),
    },
  ];

  test("an ask past expiresAt is expired by the sweep, the call is rejected, and the child's turn proceeds", async () => {
    const world = await escalationWorld({ lead: leadCalling("scribe"), delegates: patient });
    const run = world.run();
    const [pending] = await waitPending(world, world.rootId);
    const stored = (await world.other.uow.approvalAsks.get(pending!.id))!;
    expect(stored.expiresAt).toBeNull();
    stored.expiresAt = new Date(Date.now() - 1000);
    await world.other.uow.approvalAsks.save(stored);
    await world.other.uow.commit();

    const swept = await expireApprovals(world.other, { now: new Date() });
    expect(swept.expired).toEqual([pending!.id]);
    const out = await run;
    const child = (await childrenOf(world, world.rootId))[0]!;
    expect((await turnOf(world, child)).state).toBe(SessionTurnState.FinalAnswer);
    expect(world.saved).toEqual([]);
    expect(await askStateOf(world, pending!.id)).toBe("expired");
    const calls = await world.other.uow.toolCalls.ofTurn(out.turn.id);
    await world.other.uow.commit();
    expect(calls.find((row) => row.call.name === "scribe")?.call.state).toBe("succeeded");
    await expect(answerApproval(world.other, { caller: ann, sessionId: world.rootId, askId: pending!.askId, approved: true })).rejects.toMatchObject({
      code: "not_pending",
    });
  });

  test("without a sweep the waiting run notices a lapsed ask itself and proceeds without running the rejected call", async () => {
    const world = await escalationWorld({ lead: leadCalling("scribe"), delegates: patient });
    const run = world.run();
    const [pending] = await waitPending(world, world.rootId);
    const stored = (await world.other.uow.approvalAsks.get(pending!.id))!;
    stored.expiresAt = new Date(world.clock.now().getTime() + 1000);
    await world.other.uow.approvalAsks.save(stored);
    await world.other.uow.commit();
    world.clock.advance(5);
    await run;
    const child = (await childrenOf(world, world.rootId))[0]!;
    expect((await turnOf(world, child)).state).toBe(SessionTurnState.FinalAnswer);
    expect(await askStateOf(world, pending!.id)).toBe("expired");
    expect(world.saved).toEqual([]);
  });

  test("an escalated question that expires lets the child proceed with its own recommendation", async () => {
    const questionDelegates = () => [
      {
        name: "asker",
        description: "Asks a question.",
        agent: delegateAgent(
          "asker",
          new ScriptedGenerator(
            toolCall("ask_user_question", {
              input: { title: "Pick", questions: [{ id: "q1", title: "Which?", options: [{ id: "a", title: "A" }] }] },
            }),
            answer("proceeded with my recommendation"),
          ),
          { settings: { approvals: { approvalTimeout: null, askTimeout: null } } },
        ),
      },
    ];
    const world = await escalationWorld({ lead: leadCalling("asker"), delegates: questionDelegates });
    const run = world.run();
    const [pending] = await waitPending(world, world.rootId);
    expect(pending!.tool).toBe("question");
    const stored = (await world.other.uow.approvalAsks.get(pending!.id))!;
    stored.expiresAt = new Date(Date.now() - 1000);
    await world.other.uow.approvalAsks.save(stored);
    await world.other.uow.commit();

    const swept = await expireApprovals(world.other, { now: new Date() });
    expect(swept.expired).toEqual([pending!.id]);
    const out = await run;
    const child = (await childrenOf(world, world.rootId))[0]!;
    expect((await turnOf(world, child)).state).toBe(SessionTurnState.FinalAnswer);
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
  });

  test("by default an ask expires when the approvals timeout does", async () => {
    const world = await escalationWorld({ lead: leadCalling("scribe"), delegates: (saved) => [writer("scribe", "never", saved)] });
    const { done, run } = world.start();
    const [pending] = await waitPending(world, world.rootId);
    expect(pending!.expiresAt!.getTime() - pending!.createdAt.getTime()).toBe(90_000);
    await run.cancel("done");
    await done;
  });

  test("the sweep cancels the ask of a turn that is gone", async () => {
    const world = await escalationWorld({ lead: leadCalling("scribe"), delegates: (saved) => [writer("scribe", "x", saved)] });
    const { done, run } = world.start();
    await waitPending(world, world.rootId);
    await run.cancel("done");
    const out = await done;
    const orphan = newSessionApprovalAsk({
      askId: "approve:tu-9",
      rootSessionId: world.rootId,
      raisedSessionId: world.rootId,
      raisedTurnId: out.turn.id,
      path: [world.rootId],
      tool: "save_note",
      createdAt: new Date(),
    });
    await world.other.uow.approvalAsks.add(orphan);
    await world.other.uow.commit();
    const swept = await expireApprovals(world.other, { now: new Date() });
    expect(swept.canceled).toContain(orphan.id);
    expect(await askStateOf(world, orphan.id)).toBe(SessionApprovalState.Canceled);
  });
});
