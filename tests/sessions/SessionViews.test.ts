import { describe, expect, test } from "bun:test";

import type { ManualClock } from "@agent-harness/core/Clock";
import { SessionTurnState } from "@agent-harness/sessions/records/index";
import { markSeen } from "@agent-harness/sessions/services/SessionViews";
import { listDelegates, ensureSubAgentSessionType, SUBAGENT_SESSION_TYPE } from "@agent-harness/sessions/services/SessionSubAgents";
import { DelegateState } from "@agent-harness/core";
import { seedSession, seedTurn } from "../db/support";
import { ScriptedGenerator, ann, answer, bob } from "./SubAgentSupport";
import { freshEnv } from "./ServicesCSupport";

async function world() {
  const made = await freshEnv(new ScriptedGenerator(answer("x")));
  await ensureSubAgentSessionType(made.uow);
  await made.uow.commit();
  return made;
}

describe("markSeen", () => {
  test("stamps the server's time, upserts, and is per viewer", async () => {
    const w = await world();
    const clock = w.clock as ManualClock;
    const first = await markSeen(w.env, { caller: ann, sessionId: w.session.id });
    expect(first).toEqual({ sessionId: w.session.id, viewedAt: clock.now() });
    clock.advance(60);
    const second = await markSeen(w.env, { caller: ann, sessionId: w.session.id });
    expect(second.viewedAt.getTime()).toBe(first.viewedAt.getTime() + 60_000);
    const rows = await w.uow.sessionViews.ofSessions(w.session.tenant, ann.id, [w.session.id]);
    expect(rows.map((row) => row.viewedAt.getTime())).toEqual([second.viewedAt.getTime()]);
    expect(await w.uow.sessionViews.ofSessions(w.session.tenant, "someone-else", [w.session.id])).toEqual([]);
  });

  test("is refused for a session the caller cannot view", async () => {
    const w = await world();
    await expect(markSeen(w.env, { caller: bob, sessionId: w.session.id })).rejects.toMatchObject({ code: "session_not_found" });
    expect(await w.uow.sessionViews.ofSessions(w.session.tenant, bob.id, [w.session.id])).toEqual([]);
  });
});

describe("listDelegates carries the agent state and the seen time", () => {
  test("done until the caller marks the session seen after the turn ended, then idle", async () => {
    const w = await world();
    const clock = w.clock as ManualClock;
    const { session, timeline } = await seedSession(w.uow, { ownerId: "ann", sessionType: SUBAGENT_SESSION_TYPE, parentSessionId: w.session.id, agentRef: "helper" });
    await seedTurn(w.uow, session, timeline, 0, { state: SessionTurnState.FinalAnswer, endedAt: new Date(clock.now().getTime() - 1000) });
    await w.uow.commit();

    const before = (await listDelegates(w.env, { caller: ann, sessionId: w.session.id }))[0]!;
    expect(before).toMatchObject({ agentState: DelegateState.Done, agentStateCause: null, viewedAt: null });

    const seen = await markSeen(w.env, { caller: ann, sessionId: session.id });
    await w.uow.commit();
    const after = (await listDelegates(w.env, { caller: ann, sessionId: w.session.id }))[0]!;
    expect(after).toMatchObject({ agentState: DelegateState.Idle, viewedAt: seen.viewedAt });
  });
});
