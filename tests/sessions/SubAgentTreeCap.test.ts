import { afterEach, describe, expect, test } from "bun:test";

import { SUBAGENT_TREE_FULL_CODE, maxLiveSubagentsPerTree, setMaxLiveSubagentsPerTree, treeFullMessage, treeSlots } from "@agent-harness/agent";
import { openStorage } from "@agent-harness/storage/Storage";
import { lazyUnit } from "@agent-harness/storage/LazyUnit";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { seedSession, sourceOf } from "./ServicesCSupport";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { ScriptedGenerator, ann, answer, callThenAnswer, childrenOfLead, delegateAgent, subAgentWorld } from "./SubAgentSupport";

class BrokenModel extends ScriptedGenerator {
  override generate(): ReturnType<ScriptedGenerator["generate"]> {
    return Promise.reject(new Error("the model is down"));
  }

  override stream(): ReturnType<ScriptedGenerator["stream"]> {
    throw new Error("the model is down");
  }
}

const worker = (script: ScriptedGenerator = new ScriptedGenerator(answer("done"))) => ({
  name: "worker",
  description: "Does a task.",
  agent: delegateAgent("worker", script),
});

async function lead(limit: number, generator?: ScriptedGenerator) {
  setMaxLiveSubagentsPerTree(limit);
  const world = await subAgentWorld(callThenAnswer("worker", "do it"), () => [worker(generator)]);
  const rootId = world.session.id;
  const run = async () => {
    const out = await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    const calls = await world.uow.toolCalls.ofTurn(out.turn.id);
    await world.uow.commit();
    return JSON.stringify(calls.find((call) => call.call.name === "worker")?.call);
  };
  return { world, rootId, run };
}

afterEach(() => setMaxLiveSubagentsPerTree(undefined));

describe("the live sub-agent cap of one task tree", () => {
  test("a call at the limit is refused with the readable text and the code", async () => {
    const { world, rootId, run } = await lead(2);
    const held = [treeSlots.reserve(rootId, 2), treeSlots.reserve(rootId, 2)];
    try {
      const text = await run();
      expect(text).toContain(SUBAGENT_TREE_FULL_CODE);
      expect(text).toContain(treeFullMessage({ running: 2, limit: 2 }));
      expect(await childrenOfLead(world)).toHaveLength(0);
    } finally {
      for (const slot of held) if ("release" in slot) slot.release();
    }
  });

  test("a finished delegate frees its place, so the next call starts", async () => {
    const { world, rootId, run } = await lead(1);
    expect(await run()).not.toContain(SUBAGENT_TREE_FULL_CODE);
    expect(treeSlots.running(rootId)).toBe(0);
    expect(await childrenOfLead(world)).toHaveLength(1);
  });

  test("a delegate that fails frees its place too", async () => {
    const { rootId, run } = await lead(1, new BrokenModel());
    await run();
    expect(treeSlots.running(rootId)).toBe(0);
  });

  test("the limit is read when a call starts", async () => {
    const { rootId, run } = await lead(3);
    expect(maxLiveSubagentsPerTree()).toBe(3);
    const held = treeSlots.reserve(rootId, 3);
    setMaxLiveSubagentsPerTree(1);
    try {
      expect(await run()).toContain(SUBAGENT_TREE_FULL_CODE);
    } finally {
      if ("release" in held) held.release();
    }
  });
});

test("a child with its own unit can inherit its parent on a serialized connection", async () => {
  await using storage = await openStorage("libsql::memory:");
  await storage.createSchema();
  await using uow = await storage.unitOfWork("lead");
  const { session } = await seedSession(uow, { ownerId: ann.id });
  await uow.commit();
  const env = createSessionEnv({
    uow, heartbeatSeconds: 0,
    openAssignmentUnit: () => lazyUnit(storage.unitOfWork("assignment")),
    agents: sourceOf(new ScriptedGenerator(...callThenAnswer("worker", "inspect")), { delegates: [worker()] }),
  });
  await generate(env, { caller: ann, sessionId: session.id, message: "go" });
  await uow.commit();
  expect(await uow.sessions.childrenOf(session.id)).toHaveLength(1);
  expect(treeSlots.running(session.id)).toBe(0);
}, 10000);
