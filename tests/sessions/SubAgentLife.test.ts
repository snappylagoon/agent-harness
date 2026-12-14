import { describe, expect, test } from "bun:test";

import {
  SessionState,
  SessionTurnState,
  SubAgentLifeEvent,
  SubAgentLifeKind,
  subAgentLifeOf,
  subAgentLifeStep,
  type SubAgentLife,
} from "@agent-harness/sessions/records/index";
import { archiveExpiredSubAgents, reopenArchivedSubAgent } from "@agent-harness/sessions/services/SessionSubAgentArchive";
import { SUBAGENT_SESSION_TYPE, ensureSubAgentSessionType, listSubAgents } from "@agent-harness/sessions/services/SessionSubAgents";
import { seedSession, seedTurn } from "../db/support";
import { ScriptedGenerator, ann, answer } from "./SubAgentSupport";
import { freshEnv } from "./ServicesCSupport";

const T0 = new Date(Date.UTC(2026, 0, 1, 12, 0, 0));
const active: SubAgentLife = { kind: SubAgentLifeKind.Active };
const completed: SubAgentLife = { kind: SubAgentLifeKind.Completed, completedAt: T0 };
const archived: SubAgentLife = { kind: SubAgentLifeKind.Archived };
const at = (seconds: number) => ({ at: new Date(T0.getTime() + seconds * 1000), ttlSeconds: 120 });

describe("the sub-agent life, read off persisted facts", () => {
  const ended = { turnState: SessionTurnState.FinalAnswer, endedAt: T0, pendingApprovals: 0 };
  test.each([
    { name: "a finished turn", facts: { sessionState: SessionState.Active, ...ended }, kind: SubAgentLifeKind.Completed },
    { name: "a failed turn", facts: { sessionState: SessionState.Active, ...ended, turnState: SessionTurnState.Failed }, kind: SubAgentLifeKind.Completed },
    { name: "a canceled turn", facts: { sessionState: SessionState.Active, ...ended, turnState: SessionTurnState.Canceled }, kind: SubAgentLifeKind.Completed },
    { name: "a running turn", facts: { sessionState: SessionState.Active, turnState: SessionTurnState.Running, endedAt: null, pendingApprovals: 0 }, kind: SubAgentLifeKind.Active },
    { name: "no turn yet", facts: { sessionState: SessionState.Active, turnState: null, endedAt: null, pendingApprovals: 0 }, kind: SubAgentLifeKind.Active },
    { name: "an ended turn that holds an ask", facts: { sessionState: SessionState.Active, ...ended, pendingApprovals: 1 }, kind: SubAgentLifeKind.Active },
    { name: "a closed session", facts: { sessionState: SessionState.Closed, ...ended }, kind: SubAgentLifeKind.Archived },
  ])("$name is $kind", ({ facts, kind }) => {
    expect(subAgentLifeOf(facts).kind).toBe(kind);
  });
});

describe("the transition table", () => {
  test.each([
    { from: active, event: SubAgentLifeEvent.TurnStarted, now: 0, to: SubAgentLifeKind.Active },
    { from: active, event: SubAgentLifeEvent.TurnEnded, now: 5, to: SubAgentLifeKind.Completed },
    { from: active, event: SubAgentLifeEvent.Expired, now: 999, to: null },
    { from: active, event: SubAgentLifeEvent.Restored, now: 0, to: null },
    { from: completed, event: SubAgentLifeEvent.TurnStarted, now: 10, to: SubAgentLifeKind.Active },
    { from: completed, event: SubAgentLifeEvent.TurnEnded, now: 10, to: SubAgentLifeKind.Completed },
    { from: completed, event: SubAgentLifeEvent.Expired, now: 119, to: null },
    { from: completed, event: SubAgentLifeEvent.Expired, now: 120, to: SubAgentLifeKind.Archived },
    { from: completed, event: SubAgentLifeEvent.Restored, now: 200, to: null },
    { from: archived, event: SubAgentLifeEvent.TurnStarted, now: 0, to: SubAgentLifeKind.Active },
    { from: archived, event: SubAgentLifeEvent.TurnEnded, now: 0, to: null },
    { from: archived, event: SubAgentLifeEvent.Expired, now: 999, to: null },
    { from: archived, event: SubAgentLifeEvent.Restored, now: 0, to: SubAgentLifeKind.Active },
  ])("$from.kind + $event at +$now s -> $to", ({ from, event, now, to }) => {
    expect(subAgentLifeStep(from, event, at(now))?.kind ?? null).toBe(to);
  });
});

describe("archiving the expired sub-agents", () => {
  async function world() {
    const w = await freshEnv(new ScriptedGenerator(answer("x")));
    await ensureSubAgentSessionType(w.uow);
    const lead = w.session;
    const child = async (state: SessionTurnState, ended: boolean) => {
      const made = await seedSession(w.uow, { ownerId: "ann", sessionType: SUBAGENT_SESSION_TYPE, parentSessionId: lead.id, agentRef: "explorer" });
      await seedTurn(w.uow, made.session, made.timeline, 0, { state, endedAt: ended ? w.clock.now() : null });
      return made.session;
    };
    return { w, lead, child };
  }

  test("only a sub-agent finished for the ttl is closed; it stays under its lead; a second sweep does nothing", async () => {
    const { w, lead, child } = await world();
    const done = await child(SessionTurnState.FinalAnswer, true);
    const running = await child(SessionTurnState.Running, false);
    await w.uow.commit();
    w.clock.advance(119);
    expect(await archiveExpiredSubAgents(w.env, { ttlSeconds: 120 })).toEqual([]);
    w.clock.advance(1);
    expect(await archiveExpiredSubAgents(w.env, { ttlSeconds: 120 })).toEqual([done.id]);
    await w.uow.commit();
    expect(await archiveExpiredSubAgents(w.env, { ttlSeconds: 120 })).toEqual([]);
    const listed = await listSubAgents(w.env, { caller: ann, sessionId: lead.id });
    expect(listed.map((row) => [row.id, row.state, row.parentSessionId]).sort((a, b) => a[1]!.localeCompare(b[1]!))).toEqual([
      [running.id, SessionState.Active, lead.id],
      [done.id, SessionState.Closed, lead.id],
    ]);
  });

  test("a session archived is restored once, and a restored one is a new life", async () => {
    const { w, child } = await world();
    const done = await child(SessionTurnState.FinalAnswer, true);
    await w.uow.commit();
    w.clock.advance(200);
    await archiveExpiredSubAgents(w.env, { ttlSeconds: 120 });
    await w.uow.commit();
    expect(await reopenArchivedSubAgent(w.env, done.id)).toBe(true);
    expect(await reopenArchivedSubAgent(w.env, done.id)).toBe(false);
  });
});
