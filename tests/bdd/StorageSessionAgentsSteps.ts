import { expect } from "bun:test";

import { AgentRole } from "@agent-harness/core";
import { newSession, newSessionAgent, newSessionTimeline, newSessionTurn, newSessionType } from "@agent-harness/sessions/records/index";
import type { SessionAgent } from "@agent-harness/sessions/records/index";
import { UsageGroup } from "@agent-harness/sessions/repositories/Turns";
import { inUnit, storeOf } from "./StorageSteps";
import { steps } from "./Steps";
import { World } from "./World";

// The conformance steps of the agent bindings (`session_agents`): what every database must do the same, the partial unique index first.

const BASE = Date.UTC(2026, 0, 1);
const bindingOf = (session: string, agent: string, role: string, minute: number): SessionAgent =>
  newSessionAgent({
    tenant: "acme",
    sessionId: session,
    agentId: agent,
    agentRevision: `rev-${agent}`,
    role: role as AgentRole,
    definitionSnapshot: { definition: { version: 1, agent, description: "é", instructions: "Be brief." }, instructions: "Be brief.", skills: [{ name: "s", hash: null }] },
    boundAt: new Date(BASE + minute * 60_000),
    boundBy: "ann",
  });

let minute = 0;

steps.step("session {string} is bound to agent {string}", async (world: World, session: string, agent: string) => {
  await inUnit(storeOf(world), async (uow) => {
    const before = await uow.sessionAgents.active(session, AgentRole.Primary);
    minute += 1;
    if (before !== null) {
      await uow.sessionAgents.end(before.id, new Date(BASE + minute * 60_000));
    }
    await uow.sessionAgents.add(bindingOf(session, agent, AgentRole.Primary, minute));
  });
});

steps.step("the active binding of session {string} is {string} and its history is {string}", async (world: World, session: string, agent: string, history: string) => {
  await inUnit(storeOf(world), async (uow) => {
    const active = await uow.sessionAgents.active(session, AgentRole.Primary);
    expect(active).toMatchObject({ agentId: agent, endedAt: null, agentRevision: `rev-${agent}`, boundBy: "ann", definitionSnapshot: { definition: { description: "é" }, skills: [{ name: "s", hash: null }] } });
    expect((await uow.sessionAgents.history(session)).map((row) => row.agentId).join(",")).toBe(history);
  });
});

steps.step("a {string} binding of session {string} is added and stays active", async (world: World, role: string, session: string) => {
  await inUnit(storeOf(world), async (uow) => await uow.sessionAgents.add(bindingOf(session, "first", role, 1)));
});

steps.step("adding a {string} binding of session {string} is {string}", async (world: World, role: string, session: string, answer: string) => {
  const added = await inUnit(storeOf(world), async (uow) => await uow.sessionAgents.add(bindingOf(session, "second", role, 2))).then(
    () => "accepted",
    () => "refused",
  );
  expect(added).toBe(answer);
});

steps.step("sessions {string} and {string} of agentRef {string}, each with a started turn", async (world: World, first: string, second: string, agentRef: string) => {
  await inUnit(storeOf(world), async (uow) => {
    await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
    for (const id of [first, second]) {
      const session = newSession({ id, agentRef, sessionType: "chat", ownerId: "ann", tenant: "acme" });
      await uow.sessions.add(session);
      const timeline = newSessionTimeline({ sessionId: id });
      await uow.timelines.add(timeline);
      session.activeTimelineId = timeline.id;
      await uow.sessions.save(session);
      await uow.turns.add(newSessionTurn({ sessionId: id, originTimelineId: timeline.id, depth: 0, startedAt: new Date(BASE), inputTokens: 1, outputTokens: 1 }));
    }
  });
});

steps.step("the sessions listed by agent {string} are {string}, and by agent {string} are {string}", async (world: World, one: string, ones: string, other: string, others: string) => {
  await inUnit(storeOf(world), async (uow) => {
    const idsOf = async (agentRef: string): Promise<string> => (await uow.sessions.list({ agentRef, limit: 10 })).map((session) => session.id).sort().join(",");
    expect([await idsOf(one), await idsOf(other)]).toEqual([ones, others]);
  });
});

steps.step("the usage grouped by agent has the keys {string}", async (world: World, keys: string) => {
  await inUnit(storeOf(world), async (uow) => {
    const rows = await uow.turns.usageReport({}, { group: UsageGroup.Agent });
    expect(rows.map((row) => row.key).sort().join(",")).toBe(keys);
  });
});
