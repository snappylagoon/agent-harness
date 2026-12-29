import { beforeAll, describe, expect, spyOn, test } from "bun:test";

import { OPERATIONS } from "@agent-harness/core";
import { AiUsageSchema } from "@agent-harness/core/generation/index";
import { MemoryEmbeddingSchema } from "@agent-harness/sessions/MemoryQuery";
import { newSessionTypeSettings, newSessionVector } from "@agent-harness/sessions/records/index";
import { ResolveContext, resolveMemory } from "@agent-harness/sessions/services/SessionMemoryResolution";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer, chatSaid } from "../agent/EngineSupport";
import { factWorld } from "./MemorySupport";

beforeAll(() => {
  spyOn(console, "warn").mockImplementation(() => undefined);
});

class Judge extends ScriptedGenerator {
  constructor() {
    super(answer(JSON.stringify({ same: [], updates: [], contradicts: [] }), { usage: AiUsageSchema.parse({ inputTokens: 12, outputTokens: 0 }) }));
  }

  async resolve(): Promise<unknown> {
    return { code: "unknown_model" };
  }
}

async function nearby(visibility: "owner" | "tenant") {
  const world = await factWorld();
  await world.uow.sessionTypes.addSettings(newSessionTypeSettings({ sessionType: "chat", version: 1, config: { operations: { memory: { options: { visibility }, operations: { resolve: { executors: [{ endpoint: "chat", model: "judge:m" }], budget: { max_tokens: 10 } } } } } } as never }));
  const embedding = MemoryEmbeddingSchema.parse({ model: "fake:m" });
  const vectorOf = async (statement: string, vector: number[], init: { clusterId?: string }) => {
    const fact = await world.fact(statement, init);
    const stored = newSessionVector({ ownerKind: "memory_fact", ownerId: fact.id, tenant: fact.tenant, sessionId: fact.sessionId, model: embedding.model, vector });
    await world.uow.vectors.write(stored);
    await world.uow.commit();
    return { fact, vector: stored };
  };
  await vectorOf("likes tea", [1, 0], { clusterId: "kept" });
  return { world, embedding, first: await vectorOf("likes green tea", [0.8, 0.6], {}), second: await vectorOf("likes black tea", [0.8, -0.6], {}) };
}

describe("the memory resolution's judge", () => {
  test.each([
    ["owner", "ann"],
    ["tenant", `system:${OPERATIONS["memory.resolve"].id}`],
  ] as const)("is called for the owner of an %s boundary, else a system caller: %s, with the host's screen on what it is shown", async (visibility, caller) => {
    const { world, first } = await nearby(visibility);
    const judge = new Judge();
    const env = createSessionEnv({ uow: world.uow, clock: world.clock, client: judge as never, screen: (text) => text.replaceAll("tea", "[tea]") });
    await resolveMemory(env, first.fact, { vector: first.vector });
    const sent = chatSaid(judge.requests[0]!)[0];
    expect(sent?.text).toContain("[tea]");
    expect(judge.callers[0]?.id).toBe(caller);
  });

  test("is paid by the turn that stated the new fact", async () => {
    const { world, first } = await nearby("tenant");
    const env = createSessionEnv({ uow: world.uow, clock: world.clock, client: new Judge() as never });
    await resolveMemory(env, first.fact, { vector: first.vector });
    const rows = await world.uow.usage.callsOfTurns([first.fact.sourceTurnId]);
    expect(rows.map((row) => [row.purpose, row.sessionId])).toEqual([[OPERATIONS["memory.resolve"].id, first.fact.sessionId]]);
  });

  test("with its allowance spent leaves the fact unresolved, makes no call, and does not fail the pass", async () => {
    const { world, first, second } = await nearby("tenant");
    const judge = new Judge();
    const env = createSessionEnv({ uow: world.uow, clock: world.clock, client: judge as never });
    const context = new ResolveContext();
    const one = await resolveMemory(env, first.fact, { vector: first.vector, context });
    const two = await resolveMemory(env, second.fact, { vector: second.vector, context });
    expect([one.action, two.action, two.judged]).toEqual(["new", "unresolved", false]);
    expect(judge.calls).toBe(1);
  });
});
