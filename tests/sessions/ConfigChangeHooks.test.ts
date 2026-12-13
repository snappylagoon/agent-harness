import { describe, expect, test } from "bun:test";

import { HookDispatcher, HookEvent } from "@agent-harness/agent";
import type { HookPayload } from "@agent-harness/agent";
import { SessionConfigSchema } from "@agent-harness/sessions/records";
import { updateSession } from "@agent-harness/sessions/services/Sessions";
import { createSessionType } from "@agent-harness/sessions/services/SessionTypes";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";
import { ann, sourceOf } from "./ServicesCSupport";

const SECRET = "sk-live-do-not-leak";

async function world(withHooks: boolean) {
  const made = fresh();
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();
  const dispatcher = new HookDispatcher();
  const seen: HookPayload[] = [];
  dispatcher.register({ id: "see", event: HookEvent.ConfigChange, handler: (payload) => void seen.push(payload) });
  const env = createSessionEnv({
    uow: made.uow,
    clock: made.clock,
    agents: sourceOf(new ScriptedGenerator(answer("hi")), { clock: made.clock }),
    heartbeatSeconds: 0,
    hooks: withHooks ? dispatcher : null,
  });
  await createSessionType(env, { caller: ann, code: "kind", name: "Kind" });
  return { ...seeded, env, seen, idle: () => dispatcher.idle(null, 2000) };
}

describe("config_change from the settings writes", () => {
  test("a session update names the keys that changed, once, and no value", async () => {
    const w = await world(true);
    await updateSession(w.env, { caller: ann, sessionId: w.session.id, title: SECRET, labels: { team: SECRET } });
    await w.idle();
    expect(w.seen).toHaveLength(1);
    expect(w.seen[0]).toMatchObject({
      layer: "session",
      target_id: w.session.id,
      session_id: w.session.id,
      tenant: "acme",
      turn_id: null,
      keys: ["labels.team", "title"],
    });
    expect(JSON.stringify(w.seen)).not.toContain(SECRET);
  });

  test("a session update that changes nothing emits nothing", async () => {
    const w = await world(true);
    await updateSession(w.env, { caller: ann, sessionId: w.session.id, title: null });
    await w.idle();
    expect(w.seen).toHaveLength(0);
  });

  test("a type settings update names the dotted paths, once, and no value; an unchanged one emits nothing", async () => {
    const w = await world(true);
    const config = SessionConfigSchema.parse({ instructions: { text: SECRET }, limits: { maxTurns: 3 } });
    await updateSessionTypeSettings(w.env, { caller: ann, code: "kind", config });
    await updateSessionTypeSettings(w.env, { caller: ann, code: "kind", config });
    await updateSessionTypeSettings(w.env, { caller: ann, code: "kind", config: SessionConfigSchema.parse({ limits: { maxTurns: 4 } }) });
    await w.idle();
    expect(w.seen.map((payload) => payload.keys)).toEqual([["instructions.text", "limits.maxTurns"], ["limits.maxTurns"]]);
    expect(w.seen[0]).toMatchObject({ layer: "session_type", target_id: "kind", session_type: "kind", session_id: null });
    expect(JSON.stringify(w.seen)).not.toContain(SECRET);
  });

  test("with no dispatcher the writes behave as before", async () => {
    const w = await world(false);
    const { session } = await updateSession(w.env, { caller: ann, sessionId: w.session.id, title: "t" });
    const { changed } = await updateSessionTypeSettings(w.env, { caller: ann, code: "kind", config: SessionConfigSchema.parse({ limits: { maxTurns: 3 } }) });
    expect([session.title, changed, w.seen.length]).toEqual(["t", true, 0]);
  });
});
