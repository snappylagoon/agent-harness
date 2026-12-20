import { describe, expect, test } from "bun:test";

import { HookDispatcher, HookEvent } from "@agent-harness/agent";
import type { HookPayload } from "@agent-harness/agent";
import { SessionState } from "@agent-harness/sessions/records/Session";
import { deleteSession, updateSession } from "@agent-harness/sessions/services/Sessions";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";
import { ann, sourceOf } from "./ServicesCSupport";

/** An in-memory session of tenant `acme` whose turns run the hooks of `dispatcher`; what each hook was given is in `seen`. */
async function world(events: readonly string[]) {
  const made = fresh();
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();
  const dispatcher = new HookDispatcher();
  const seen: HookPayload[] = [];
  for (const event of events) {
    dispatcher.register({ id: `see_${event}`, event, handler: (payload) => void seen.push(payload) });
  }
  const env = createSessionEnv({
    uow: made.uow,
    clock: made.clock,
    agents: sourceOf(new ScriptedGenerator(answer("hi there")), { clock: made.clock }),
    heartbeatSeconds: 0,
    hooks: dispatcher,
  });
  const send = async (message = "hello"): Promise<{ turnId: string; events: { kind?: string; hookId?: string }[] }> => {
    const items: { kind?: string; hookId?: string }[] = [];
    let turnId = "";
    for await (const item of generate(env, { caller: ann, sessionId: seeded.session.id, message })) {
      if (typeof item === "object" && item !== null && "turn" in item) {
        turnId = (item as { turn: { id: string } }).turn.id;
      } else {
        items.push(item as never);
      }
    }
    await dispatcher.idle(turnId, 2000);
    return { turnId, events: items };
  };
  return { ...made, ...seeded, env, dispatcher, seen, send };
}

describe("the session turn fires the hooks of its env", () => {
  test("a first turn fires session_start with the session's fields, then the loop's events carry the session and tenant", async () => {
    const w = await world([HookEvent.SessionStart, HookEvent.MessageDisplay]);
    const { turnId } = await w.send();
    const [start] = w.seen.filter((payload) => payload.event === "session_start");
    expect(start).toMatchObject({
      session_id: w.session.id,
      tenant: "acme",
      turn_id: turnId,
      source: "create",
      agent_id: "agent",
      session_type: "chat",
      owner_id: "ann",
      trigger: w.session.trigger,
      parent_session_id: null,
    });
    const [shown] = w.seen.filter((payload) => payload.event === "message_display");
    expect(shown).toMatchObject({ session_id: w.session.id, tenant: "acme", turn_id: turnId, text: "hi there" });
  });

  test("a second turn does not start the session again", async () => {
    const w = await world([HookEvent.SessionStart]);
    await w.send();
    await w.send("and again");
    expect(w.seen.filter((payload) => payload.event === "session_start")).toHaveLength(1);
  });

  test("the invocations are on the turn's events, after the event that caused them", async () => {
    const w = await world([HookEvent.SessionStart]);
    const { events } = await w.send();
    const lines = events.filter((event) => event.kind?.startsWith("hook.")).map((event) => `${event.hookId}:${event.kind}`);
    expect(lines).toEqual(["see_session_start:hook.started", "see_session_start:hook.completed"]);
  });

  test("the session's matcher is its type: a hook for another type is not called", async () => {
    const w = await world([]);
    const seen: string[] = [];
    w.dispatcher.register({ id: "chat", event: "SessionStart", matcher: "chat", handler: () => void seen.push("chat") });
    w.dispatcher.register({ id: "batch", event: "SessionStart", matcher: "batch", handler: () => void seen.push("batch") });
    await w.send();
    expect(seen).toEqual(["chat"]);
  });
});

describe("session_end", () => {
  test.each([
    ["closed", (w: Awaited<ReturnType<typeof world>>) => updateSession(w.env, { caller: ann, sessionId: w.session.id, state: SessionState.Closed }), "active", SessionState.Closed],
    ["deleted", (w: Awaited<ReturnType<typeof world>>) => deleteSession(w.env, { caller: ann, sessionId: w.session.id }), "active", null],
  ])("a session %s fires it outside any turn", async (reason, act, from, to) => {
    const w = await world([HookEvent.SessionEnd]);
    await act(w);
    await w.uow.commit();
    await w.dispatcher.idle(null, 2000);
    expect(w.seen).toHaveLength(1);
    expect(w.seen[0]).toMatchObject({
      event: "session_end",
      session_id: w.session.id,
      tenant: "acme",
      turn_id: null,
      seq: null,
      reason,
      session_type: "chat",
      from_state: from,
      to_state: to,
    });
  });

  test("closing a session that is closed already fires nothing", async () => {
    const w = await world([HookEvent.SessionEnd]);
    await updateSession(w.env, { caller: ann, sessionId: w.session.id, state: SessionState.Closed });
    await updateSession(w.env, { caller: ann, sessionId: w.session.id, state: SessionState.Closed });
    await w.uow.commit();
    await w.dispatcher.idle(null, 2000);
    expect(w.seen).toHaveLength(1);
  });
});
