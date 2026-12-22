import { describe, expect, test } from "bun:test";

import { newSessionMessageContext, newSessionPromptSnapshot, promptDigest } from "@agent-harness/sessions/records/index";
import { fresh, seedSession } from "../db/support";

const parts = [
  { kind: "system", name: "base", text: "first" },
  { kind: "skill", name: "style", text: "second" },
];
const tools = [
  { name: "note", description: "Write a note", parameters: { type: "object" } },
  { name: "read", description: null, parameters: { type: "object" } },
];
const digest = promptDigest(parts, tools);
const snapshot = (tenant: string) => newSessionPromptSnapshot({ tenant, digest, systemParts: parts, tools });

async function world() {
  const made = fresh();
  const one = await seedSession(made.uow);
  const two = await seedSession(made.uow);
  await made.uow.commit();
  const context = (session: { id: string; tenant: string }, messageId: string, promptDigest: string | null) =>
    newSessionMessageContext({ turnId: `turn-${messageId}`, messageId, tenant: session.tenant, sessionId: session.id, purpose: "turn", step: 1, model: "m", at: new Date(0), promptDigest });
  return { ...made, one: one.session, two: two.session, context };
}

describe("prompt snapshots", () => {
  test("recording twice keeps one row; a read returns the parts and tools in order", async () => {
    const w = await world();
    await w.uow.usage.recordPromptSnapshot(snapshot(w.one.tenant));
    await w.uow.usage.recordPromptSnapshot({ ...snapshot(w.one.tenant), systemParts: [] });
    await w.uow.commit();
    const found = await w.uow.usage.promptSnapshot(w.one.tenant, digest);
    expect(found).toMatchObject({ digest, systemParts: parts, tools });
  });

  test("an unknown digest reads back null", async () => {
    const w = await world();
    expect(await w.uow.usage.promptSnapshot(w.one.tenant, "missing")).toBeNull();
  });

  test("a context row written without a digest reads back null", async () => {
    const w = await world();
    await w.uow.usage.recordContext(w.context(w.one, "m1", null));
    await w.uow.commit();
    expect((await w.uow.usage.contextsOfTurns(["turn-m1"]))[0]?.promptDigest).toBeNull();
  });

  test("deleting a session drops its snapshot unless another session still uses it", async () => {
    const w = await world();
    await w.uow.usage.recordPromptSnapshot(snapshot(w.one.tenant));
    await w.uow.usage.recordContext(w.context(w.one, "m1", digest));
    await w.uow.usage.recordContext(w.context(w.two, "m2", digest));
    await w.uow.commit();
    await w.uow.sessions.delete(w.one.id);
    await w.uow.commit();
    expect(await w.uow.usage.promptSnapshot(w.one.tenant, digest)).not.toBeNull();
    await w.uow.sessions.delete(w.two.id);
    await w.uow.commit();
    expect(await w.uow.usage.promptSnapshot(w.one.tenant, digest)).toBeNull();
  });
});
