import { describe, expect, test } from "bun:test";

import { AgentRole, AiCallerSchema, parseAgentYaml } from "@agent-harness/core";
import type { AgentCatalogEntry, AgentMissing, IAgentCatalog } from "@agent-harness/sessions";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { effectiveAgentRef } from "@agent-harness/sessions/EffectiveAgent";
import { newSessionAgent } from "@agent-harness/sessions/records/index";
import { getSessionAgent } from "@agent-harness/sessions/services/SessionAgentBinding";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { SessionDelegateRunner } from "@agent-harness/sessions/services/SessionSubAgents";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { fresh, seedSession } from "../db/support";
import { ScriptedGenerator, answer, delegateAgent, noteTool, toolCall } from "./SubAgentSupport";
import { AiPermissionMode } from "@agent-harness/agent/tools/Permissions";

// A delegate that names a catalog agent runs its child session as that agent: a `delegate` row of session_agents (phase 6 of
// docs/specs/AGENTS_PLAN.md); and the agent a session is known by is its primary binding, else agentRef.

const ann = AiCallerSchema.parse({ id: "ann" });
const YAML = "version: 1\nagent: reviewer\ndescription: Reviews a diff\ninstructions: Review.\n";

function catalogOf(missing: Partial<AgentMissing> = {}): IAgentCatalog {
  return {
    get: (id): AgentCatalogEntry | null => {
      if (id !== "reviewer" && id !== "needy") {
        return null;
      }
      const parsed = parseAgentYaml(YAML);
      if (!parsed.ok) {
        throw new Error("bad yaml");
      }
      return { definition: parsed.definition, revision: parsed.revision, missing: () => ({ skills: id === "needy" ? ["ghost"] : [], mcp: [], tools: [], ...missing }) };
    },
  };
}

async function world() {
  const { uow, clock } = fresh();
  const { session } = await seedSession(uow);
  const source = new StaticAgentSource(() => delegateAgent("child", new ScriptedGenerator(answer("reviewed"))));
  const env = createSessionEnv({ uow, clock, agents: source, heartbeatSeconds: 0, agentCatalog: catalogOf() });
  const runner = new SessionDelegateRunner(env, { startTurn, executeTurn }, session.id, "turn_parent");
  const run = (agentId: string | undefined) =>
    runner.run({
      delegate: { name: "reviewer", description: "Reviews", agent: delegateAgent("reviewer", new ScriptedGenerator(answer("plain"))), ...(agentId === undefined ? {} : { agentId }) },
      task: "review it",
      callId: "call_1",
      caller: ann,
      approver: null,
      signal: undefined,
      instructions: undefined,
      budget: { maxSteps: 5, maxSeconds: 30 },
    });
  return { uow, session, run };
}

describe("a delegate and the catalog", () => {
  test.each([
    [AiPermissionMode.Bypass, 0, ["written"]],
    [AiPermissionMode.Manual, 1, []],
  ] as const)("a catalog child uses the %s parent grant even with a custom agent source", async (mode, expectedAsks, expectedSaved) => {
    const { uow, clock } = fresh();
    const { session } = await seedSession(uow);
    const saved: string[] = [];
    let asks = 0;
    const source = new StaticAgentSource((_session, _config, commit) => delegateAgent("child", new ScriptedGenerator(toolCall("save_note", { input: { text: "written" } }), answer("done")), {
      commit, tools: [noteTool(saved)], settings: { permissions: { mode: AiPermissionMode.Bypass } },
    }));
    const env = createSessionEnv({ uow, clock, agents: source, heartbeatSeconds: 0, agentCatalog: catalogOf() });
    const runner = new SessionDelegateRunner(env, { startTurn, executeTurn }, session.id, "turn_parent", async () => { asks += 1; return false; }, { mode });
    await runner.run({
      delegate: { name: "reviewer", description: "Reviews", agentId: "reviewer", agent: delegateAgent("placeholder", new ScriptedGenerator(answer("unused")), { settings: { permissions: { mode: AiPermissionMode.Manual } } }) },
      task: "write", callId: "call_write", caller: ann, approver: null, signal: undefined, instructions: undefined, budget: {},
    });
    expect([asks, saved]).toEqual([expectedAsks, [...expectedSaved]]);
  });

  test("a delegate naming a catalog agent writes a delegate row for the child and runs as the host's source", async () => {
    const w = await world();
    const out = await w.run("reviewer");
    const rows = await w.uow.sessionAgents.history(out.childSessionId!);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ agentId: "reviewer", role: AgentRole.Delegate, endedAt: null, boundBy: "ann" });
    expect(rows[0]!.agentRevision).toHaveLength(12);
    expect(rows[0]!.definitionSnapshot.instructions).toBe("Review.");
    expect((await w.uow.sessions.get(out.childSessionId!))!.agentRef).toBe("reviewer");
    expect(out.response.status).toBe("completed");
    expect(await w.uow.sessionAgents.history(w.session.id)).toHaveLength(0);
  });

  test("a delegate that is not a catalog agent writes no row", async () => {
    const w = await world();
    const out = await w.run(undefined);
    expect(await w.uow.sessionAgents.history(out.childSessionId!)).toHaveLength(0);
    expect((await w.uow.sessions.get(out.childSessionId!))!.agentRef).toBe("reviewer");
  });

  test.each([
    ["not in the catalog", "ghost-agent", "agent_not_found"],
    ["naming what the host lacks", "needy", "agent_unresolved"],
  ])("an agent %s is refused with its code before a child session is made", async (_name, agentId, code) => {
    const w = await world();
    await expect(w.run(agentId)).rejects.toMatchObject({ code });
    expect(await w.uow.sessions.childrenOf(w.session.id)).toHaveLength(0);
  });
});

describe("effectiveAgentRef", () => {
  const bound = (role: AgentRole) =>
    newSessionAgent({ tenant: "default", sessionId: "s", agentId: "reviewer", agentRevision: "r", role, definitionSnapshot: { definition: {} as never, instructions: "", skills: [] } });

  test.each([
    ["no binding", null, "legacy"],
    ["an active primary binding", AgentRole.Primary, "reviewer"],
    ["only a delegate binding", AgentRole.Delegate, "legacy"],
  ])("with %s it is %s", async (_name, role, expected) => {
    const { uow } = fresh();
    const { session } = await seedSession(uow, { agentRef: "legacy" });
    if (role !== null) {
      await uow.sessionAgents.add({ ...bound(role), sessionId: session.id });
    }
    expect(await effectiveAgentRef(uow, session.id, session.agentRef)).toBe(expected);
  });
});

describe("getSessionAgent", () => {
  test.each([
    ["a primary binding", AgentRole.Primary, "reviewer"],
    ["a sub-agent's delegate binding", AgentRole.Delegate, "reviewer"],
    ["no binding", null, null],
  ] as const)("with %s it names %s", async (_name, role, expected) => {
    const { uow, clock } = fresh();
    const { session } = await seedSession(uow, { ownerId: "ann" });
    if (role !== null) {
      await uow.sessionAgents.add({ ...newSessionAgent({ tenant: "default", sessionId: session.id, agentId: "reviewer", agentRevision: "r", role, definitionSnapshot: { definition: {} as never, instructions: "", skills: [] } }), sessionId: session.id });
    }
    await uow.commit();
    const env = createSessionEnv({ uow, clock, heartbeatSeconds: 0 });
    expect((await getSessionAgent(env, { caller: ann, sessionId: session.id })).binding?.agentId ?? null).toBe(expected);
  });
});
