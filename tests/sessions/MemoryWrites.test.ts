import { describe, expect, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { SessionRefused } from "@agent-harness/sessions/Errors";
import { addSessionMemory, editSessionMemory, removeSessionMemory } from "@agent-harness/sessions/services/SessionMemory";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { factWorld } from "./MemorySupport";

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });

async function world() {
  const made = await factWorld();
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, agents: null, heartbeatSeconds: 0 });
  return { ...made, env };
}

describe("addSessionMemory", () => {
  test("a manual fact carries its session's scope, the head turn and the caller, and is recorded", async () => {
    const w = await world();
    const { memory } = await addSessionMemory(w.env, { caller: ann, sessionId: w.session.id, kind: "fact", statement: "likes tea" });
    await w.uow.commit();
    expect(memory).toMatchObject({ origin: "manual", createdBy: "ann", sourceTurnId: w.turn.id, tenant: "acme", sessionId: w.session.id });
    const [change] = await w.uow.memories.changesOf(w.session.id);
    expect(change).toMatchObject({ action: "added", memoryIds: [memory.id], by: "ann" });
  });

  test.each([
    ["an empty kind", { kind: "", statement: "x" }, "invalid_input"],
    ["an empty statement", { kind: "fact", statement: "" }, "invalid_input"],
    ["a kind that is not a label name", { kind: "not a kind!", statement: "x" }, "memory_kind_not_allowed"],
  ])("%s is refused", async (_name, input, code) => {
    const w = await world();
    const refused = addSessionMemory(w.env, { caller: ann, sessionId: w.session.id, ...input });
    await expect(refused).rejects.toBeInstanceOf(SessionRefused);
    await expect(refused).rejects.toMatchObject({ code });
  });

  test("a caller who may not administer the session does not find it", async () => {
    const w = await world();
    await expect(addSessionMemory(w.env, { caller: bob, sessionId: w.session.id, kind: "fact", statement: "x" })).rejects.toMatchObject({
      code: "session_not_found",
    });
  });
});

describe("editSessionMemory", () => {
  test("an edit supersedes the old fact with an edited one and records both statements", async () => {
    const w = await world();
    const old = await w.fact("likes tea");
    const { memory, replaced } = await editSessionMemory(w.env, { caller: ann, memoryId: old.id, statement: "likes coffee" });
    await w.uow.commit();
    expect(replaced).toBe(old.id);
    expect(memory).toMatchObject({ origin: "edited", createdBy: "ann", statement: "likes coffee", sourceTurnId: old.sourceTurnId });
    expect((await w.uow.memories.get(old.id))?.supersededBy).toBe(memory.id);
    const [change] = await w.uow.memories.changesOf(w.session.id);
    expect(change).toMatchObject({ action: "edited", memoryIds: [memory.id, old.id], oldStatement: "likes tea", newStatement: "likes coffee" });
  });

  test("tags are what the edit sets, and kept when left out", async () => {
    const w = await world();
    const old = await w.fact("likes tea", { tags: ["a"] });
    const kept = await editSessionMemory(w.env, { caller: ann, memoryId: old.id, kind: "preference" });
    expect(kept.memory.tags).toEqual(["a"]);
    const cleared = await editSessionMemory(w.env, { caller: ann, memoryId: kept.memory.id, tags: [] });
    expect(cleared.memory.tags).toEqual([]);
  });

  test.each([
    ["nothing to change", {}, "nothing_to_edit"],
    ["an empty statement", { statement: "" }, "invalid_input"],
    ["a kind that is not a label name", { kind: "not a kind!" }, "memory_kind_not_allowed"],
  ])("%s is refused", async (_name, change, code) => {
    const w = await world();
    const old = await w.fact("likes tea");
    await expect(editSessionMemory(w.env, { caller: ann, memoryId: old.id, ...change })).rejects.toMatchObject({ code });
  });

  test("a superseded fact is refused, naming the one that stands now", async () => {
    const w = await world();
    const old = await w.fact("likes tea");
    const { memory } = await editSessionMemory(w.env, { caller: ann, memoryId: old.id, statement: "likes coffee" });
    await expect(editSessionMemory(w.env, { caller: ann, memoryId: old.id, statement: "again" })).rejects.toMatchObject({
      code: "memory_superseded",
      detail: { current_memory_id: memory.id },
    });
  });

  test("a fact that is not there is not found", async () => {
    const w = await world();
    await expect(editSessionMemory(w.env, { caller: ann, memoryId: "nope", statement: "x" })).rejects.toMatchObject({ code: "memory_not_found" });
  });
});

describe("removeSessionMemory", () => {
  test("a removal takes the fact, records it, and reinstates nothing when nothing named it", async () => {
    const w = await world();
    const fact = await w.fact("likes tea");
    const out = await removeSessionMemory(w.env, { caller: ann, sessionId: w.session.id, memoryId: fact.id });
    await w.uow.commit();
    expect(out).toEqual({ removed: true, removedIds: [fact.id], reinstatedIds: [] });
    expect(await w.uow.memories.get(fact.id)).toBeNull();
    const [change] = await w.uow.memories.changesOf(w.session.id);
    expect(change).toMatchObject({ action: "removed", memoryIds: [fact.id] });
  });

  test("with history it takes the edited chain too", async () => {
    const w = await world();
    const old = await w.fact("likes tea");
    const { memory } = await editSessionMemory(w.env, { caller: ann, memoryId: old.id, statement: "likes coffee" });
    await w.uow.commit();
    const out = await removeSessionMemory(w.env, { caller: ann, sessionId: w.session.id, memoryId: memory.id, withHistory: true });
    expect([...out.removedIds].sort()).toEqual([memory.id, old.id].sort());
    expect(await w.uow.memories.get(old.id)).toBeNull();
  });

  test("removing the edit alone makes the old fact active again", async () => {
    const w = await world();
    const old = await w.fact("likes tea");
    const { memory } = await editSessionMemory(w.env, { caller: ann, memoryId: old.id, statement: "likes coffee" });
    await w.uow.commit();
    const out = await removeSessionMemory(w.env, { caller: ann, sessionId: w.session.id, memoryId: memory.id });
    expect(out.reinstatedIds).toEqual([old.id]);
    expect((await w.uow.memories.get(old.id))?.supersededBy).toBeNull();
  });

  test.each([
    ["a fact that is not there", "nope", "memory_not_found"],
  ])("%s is not found", async (_name, memoryId, code) => {
    const w = await world();
    await expect(removeSessionMemory(w.env, { caller: ann, sessionId: w.session.id, memoryId })).rejects.toMatchObject({ code });
  });

  test("everywhere before the fact is resolved is refused not_resolved", async () => {
    const w = await world();
    const fact = await w.fact("likes tea");
    await expect(removeSessionMemory(w.env, { caller: ann, sessionId: w.session.id, memoryId: fact.id, everywhere: true })).rejects.toMatchObject({
      code: "not_resolved",
    });
  });
});
