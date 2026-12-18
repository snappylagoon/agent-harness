import { describe, expect, test } from "bun:test";

import type { AiCaller } from "@agent-harness/core";
import { createSession } from "@agent-harness/sessions/services/Sessions";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { fresh, seedSession } from "../db/support";

// A client-made session id (`session_id` of `sessions.create`): the first call makes the session with that id, a repeat returns it, and nobody else can take it.

const ann: AiCaller = { id: "ann", name: null, kind: "user" };
const bob: AiCaller = { id: "bob", name: null, kind: "user" };

async function world() {
  const { uow, clock } = fresh();
  await seedSession(uow);
  return { uow, env: createSessionEnv({ uow, clock, agents: null, heartbeatSeconds: 0 }) };
}
const code = async (work: Promise<unknown>): Promise<string | null> => await work.then(() => null, (error: { code?: string }) => error.code ?? "?");

describe("sessions.create with a client-made id", () => {
  test("the session takes the id, and a repeat returns it without a second one", async () => {
    const { env, uow } = await world();
    const first = await createSession(env, { caller: ann, agentRef: "a", sessionId: "client-id-0001" });
    const again = await createSession(env, { caller: ann, agentRef: "a", sessionId: "client-id-0001" });
    expect([first.session.id, first.created, again.session.id, again.created]).toEqual(["client-id-0001", true, "client-id-0001", false]);
    expect((await uow.sessions.get("client-id-0001"))?.id).toBe("client-id-0001");
  });

  test("an id of another caller is refused", async () => {
    const { env } = await world();
    await createSession(env, { caller: ann, agentRef: "a", sessionId: "client-id-0002" });
    expect(await code(createSession(env, { caller: bob, agentRef: "a", sessionId: "client-id-0002" }))).toBe("idempotency_key_taken");
  });

  test.each(["short", "has space 123", "a/b/c/d/e/f/g/h", "x".repeat(65)])("the id '%s' is refused", async (sessionId) => {
    const { env } = await world();
    expect(await code(createSession(env, { caller: ann, agentRef: "a", sessionId }))).toBe("invalid_input");
  });
});
