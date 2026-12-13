import { describe, expect, test } from "bun:test";

import { SessionTurnState } from "@agent-harness/sessions/records/index";
import { answerApproval } from "@agent-harness/sessions/services/SessionApprovals";
import {
  ann,
  childrenOf,
  escalationWorld,
  leadCalling,
  pendingAt,
  threeLevels,
  turnOf,
  waitPending,
  waitTurn,
  writer,
} from "./ApprovalEscalationSupport";

describe("an approval with nobody to ask moves up to the origin session", () => {
  test("a grandchild's write is pending at the root, listed from every session on the way, and answered at the root", async () => {
    const world = await escalationWorld({ lead: leadCalling("middle"), delegates: threeLevels() });
    const run = world.run();
    const [ask] = await waitPending(world, world.rootId);
    const middle = (await childrenOf(world, world.rootId))[0]!;
    const digger = (await childrenOf(world, middle.id))[0]!;

    // nothing is written while it waits
    expect(world.saved).toEqual([]);
    expect(ask).toMatchObject({ tool: "save_note", input: { text: "deep" }, raisedSessionId: digger.id, rootSessionId: world.rootId });
    expect(ask!.path).toEqual([world.rootId, middle.id, digger.id]);
    expect(ask!.raisedTurnId).toBe((await turnOf(world, digger)).id);
    // the same ask, from the child and from the grandchild
    for (const sessionId of [middle.id, digger.id]) {
      const seen = await pendingAt(world, sessionId);
      expect(seen.map((one) => one.id)).toEqual([ask!.id]);
      expect(seen[0]!.path).toEqual([world.rootId, middle.id, digger.id]);
    }
    // a turn waits on it: the grandchild's turn is held, no one needs to open it
    expect(await waitTurn(world, digger, [SessionTurnState.AwaitingApproval, SessionTurnState.Running])).toBeDefined();

    const answered = await answerApproval(world.other, { caller: ann, sessionId: world.rootId, askId: ask!.askId, approved: true });
    expect(answered.ask.state).toBe("answered");
    expect(answered.ask.answeredBy).toBe("ann");

    const out = await run;
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(world.saved).toEqual(["deep"]);
    expect(await pendingAt(world, world.rootId)).toEqual([]);
    expect((await turnOf(world, digger)).state).toBe(SessionTurnState.FinalAnswer);
  });

  test("a refusal at the root cancels the grandchild's turn, writes nothing, and the call that asked for it fails denied", async () => {
    const world = await escalationWorld({ lead: leadCalling("middle"), delegates: threeLevels() });
    const run = world.run();
    const [ask] = await waitPending(world, world.rootId);
    await answerApproval(world.other, { caller: ann, sessionId: world.rootId, askId: ask!.askId, approved: false, reason: "not that" });
    const out = await run;

    const middle = (await childrenOf(world, world.rootId))[0]!;
    const digger = (await childrenOf(world, middle.id))[0]!;
    expect(world.saved).toEqual([]);
    expect((await turnOf(world, digger)).state).toBe(SessionTurnState.Canceled);

    const middleCalls = await world.other.uow.toolCalls.ofTurn((await turnOf(world, middle)).id);
    const leadCalls = await world.other.uow.toolCalls.ofTurn(out.turn.id);
    await world.other.uow.commit();
    expect(middleCalls.find((row) => row.call.name === "digger")?.call.state).toBe("failed");
    // the middle agent's model went on after the denied call and answered: its own turn, and so the lead's call, completed
    expect((await turnOf(world, middle)).state).toBe(SessionTurnState.FinalAnswer);
    expect(leadCalls.find((row) => row.call.name === "middle")?.call.state).toBe("succeeded");
    expect(JSON.stringify(middleCalls.find((row) => row.call.name === "digger")?.call.result)).toContain("denied");
  });

  test("answering at the middle session works too", async () => {
    const world = await escalationWorld({ lead: leadCalling("middle"), delegates: threeLevels("mid") });
    const run = world.run();
    await waitPending(world, world.rootId);
    const middle = (await childrenOf(world, world.rootId))[0]!;
    const [seen] = await pendingAt(world, middle.id);
    await answerApproval(world.other, { caller: ann, sessionId: middle.id, askId: seen!.askId, approved: true });
    const out = await run;
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(world.saved).toEqual(["mid"]);
  });

  test("a one-level child escalates to the lead's session", async () => {
    const world = await escalationWorld({ lead: leadCalling("scribe"), delegates: (saved) => [writer("scribe", "one", saved)] });
    const run = world.run();
    const [ask] = await waitPending(world, world.rootId);
    const child = (await childrenOf(world, world.rootId))[0]!;
    expect(ask!.path).toEqual([world.rootId, child.id]);
    await answerApproval(world.other, { caller: ann, sessionId: world.rootId, askId: ask!.askId, approved: true });
    expect((await run).turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(world.saved).toEqual(["one"]);
  });
});

describe("the nearest explicit approver wins", () => {
  test("an approver on the middle level answers for the grandchild, and no stored ask is made", async () => {
    const asked: string[] = [];
    const world = await escalationWorld({
      lead: leadCalling("middle"),
      delegates: threeLevels("mine", {
        middleExtra: {
          approver: async (ask) => {
            asked.push(ask.id);
            return true;
          },
        },
      }),
    });
    const out = await world.run();
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(world.saved).toEqual(["mine"]);
    expect(asked).toHaveLength(1);
    const stored = await world.other.uow.approvalAsks.ofRoot(world.rootId);
    await world.other.uow.commit();
    expect(stored).toEqual([]);
  });

  test("the lead's own approver is lent down the whole chain", async () => {
    const asked: string[] = [];
    const world = await escalationWorld({
      lead: leadCalling("middle"),
      delegates: threeLevels("lent"),
      leadApprover: async (ask) => {
        asked.push(ask.id);
        return true;
      },
    });
    const out = await world.run();
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(world.saved).toEqual(["lent"]);
    expect(asked).toHaveLength(1);
    expect(await world.other.uow.approvalAsks.ofRoot(world.rootId)).toEqual([]);
    await world.other.uow.commit();
  });
});

describe("answering what is not there", () => {
  test("an unknown ask is ask_not_found; an answered one is not_pending", async () => {
    const world = await escalationWorld({ lead: leadCalling("middle"), delegates: threeLevels() });
    const run = world.run();
    const [ask] = await waitPending(world, world.rootId);
    await expect(answerApproval(world.other, { caller: ann, sessionId: world.rootId, askId: "nope", approved: true })).rejects.toMatchObject({
      code: "ask_not_found",
    });
    await answerApproval(world.other, { caller: ann, sessionId: world.rootId, askId: ask!.askId, approved: true });
    await expect(
      answerApproval(world.other, { caller: ann, sessionId: world.rootId, askId: ask!.askId, approved: true }),
    ).rejects.toMatchObject({ code: "not_pending" });
    await run;
  });

  test("an ask is not found from a session that is not on its path", async () => {
    const world = await escalationWorld({ lead: leadCalling("middle"), delegates: threeLevels() });
    const run = world.run();
    const [ask] = await waitPending(world, world.rootId);
    const middle = (await childrenOf(world, world.rootId))[0]!;
    const digger = (await childrenOf(world, middle.id))[0]!;
    // the grandchild's own session is on the path; a session that is not (a sibling of nothing: a fresh one) is not
    const lonely = await world.other.uow.sessions.get(world.rootId);
    await world.other.uow.commit();
    expect(lonely).not.toBeNull();
    await expect(
      answerApproval(world.other, { caller: ann, sessionId: digger.id, askId: ask!.askId, approved: true, raisedSessionId: middle.id }),
    ).rejects.toMatchObject({ code: "ask_not_found" });
    await answerApproval(world.other, { caller: ann, sessionId: digger.id, askId: ask!.askId, approved: true });
    await run;
  });
});
