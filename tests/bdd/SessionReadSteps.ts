import { expect } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { SessionError } from "@agent-harness/sessions/Errors";
import { ReadScope, readSessionHistory } from "@agent-harness/sessions/services/SessionHistoryRead";
import type { ReadSessionHistoryResult } from "@agent-harness/sessions/services/SessionHistoryRead";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { storeOf } from "./StorageSteps";
import { steps } from "./Steps";
import type { World } from "./World";

// The conformance steps of `readSessionHistory` (docs/AGENT_SESSIONS.md): the read goes through the ports only, so it must read
// the same edges, summaries and messages, and refuse the same sessions, on every database the outlines name.

type Read = { readonly result: ReadSessionHistoryResult | null; readonly code: string | null };

const reads = new WeakMap<World, Read>();

function readOf(world: World): Read {
  const read = reads.get(world);
  if (read === undefined) {
    throw new Error("nothing was read: add 'When the session is read as ... with the scopes ...'");
  }
  return read;
}

steps.step(
  "the session is read as {string} in the tenant {string} with the scopes {string}",
  async (world: World, who: string, tenant: string, scopes: string) => {
    const store = storeOf(world);
    const session = store.session!;
    const uow = await store.first.unitOfWork();
    const env = createSessionEnv({ uow });
    try {
      const result = await readSessionHistory(env, {
        tenant: tenant === "its own" ? session.tenant : tenant,
        caller: AiCallerSchema.parse({ id: who === "the owner" ? session.ownerId : who }),
        sessionId: session.id,
        scopes: scopes.split(",").map((one) => one.trim() as ReadScope),
      });
      reads.set(world, { result, code: null });
    } catch (error) {
      if (!(error instanceof SessionError)) {
        throw error;
      }
      reads.set(world, { result: null, code: error.code });
    } finally {
      await uow.commit();
    }
  },
);

steps.step("the read has the edges {string}", (world: World, expected: string) => {
  const turn = readOf(world).result?.turns[0];
  expect((turn?.edges ?? []).map((edge) => `${edge.edge}:${edge.id}:${edge.parts.map((part) => String(part["text"])).join("")}`).join(", ")).toBe(expected);
});

steps.step("the read has the summary {string}", (world: World, expected: string) => {
  expect(readOf(world).result?.turns[0]?.summary?.text).toBe(expected);
});

steps.step("the read has no summary", (world: World) => {
  expect(readOf(world).result?.turns[0]?.summary).toBeUndefined();
});

steps.step("the read has the messages {string}", (world: World, expected: string) => {
  expect((readOf(world).result?.turns[0]?.messages ?? []).map((message) => message.id).join(", ")).toBe(expected);
});

steps.step("the read was refused with {string}", (world: World, code: string) => {
  expect(readOf(world).code).toBe(code);
});
