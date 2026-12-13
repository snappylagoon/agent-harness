import { describe, expect, test } from "bun:test";

import { HookDispatcher, HookEvent, ModelSwitchReason } from "@agent-harness/agent";
import type { AiAgentConfig } from "@agent-harness/agent/records/AgentConfig";
import { switchingModel } from "@agent-harness/sessions/ModelSwitch";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";
import { ann, sourceOf } from "./ServicesCSupport";

const ON = (model: string): AiAgentConfig => ({ generation: { text: { model } } }) as AiAgentConfig;

/** A session of tenant `acme` (the agent's model is `test:m`) whose env runs the model switch hooks, or no hooks at all. */
async function world(hooked = true) {
  const made = fresh();
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();
  const dispatcher = new HookDispatcher();
  const seen: { event: string; [field: string]: unknown }[] = [];
  for (const event of [HookEvent.PreModelSwitch, HookEvent.PostModelSwitch]) {
    dispatcher.register({ id: `see_${event}`, event, handler: (payload) => void seen.push(payload) });
  }
  const env = createSessionEnv({
    uow: made.uow,
    clock: made.clock,
    agents: sourceOf(new ScriptedGenerator(answer("one"), answer("two"), answer("three")), { clock: made.clock }),
    heartbeatSeconds: 0,
    hooks: hooked ? dispatcher : null,
  });
  const send = async (settings: AiAgentConfig | null = null): Promise<string> => {
    let turnId = "";
    for await (const item of generate(env, { caller: ann, sessionId: seeded.session.id, message: "hello", settings })) {
      if (typeof item === "object" && item !== null && "turn" in item) {
        turnId = (item as { turn: { id: string } }).turn.id;
      }
    }
    await dispatcher.idle(turnId, 2000);
    return turnId;
  };
  const setType = async (model: string) =>
    await updateSessionTypeSettings(env, { caller: ann, code: "chat", config: { agent: ON(model) } as never });
  return { ...made, ...seeded, env, dispatcher, seen, send, setType };
}

describe("pre_model_switch and post_model_switch", () => {
  test("a settings write that changes the model: pre then post, scoped to the type, with no session", async () => {
    const w = await world();
    await w.setType("test:a");
    await w.setType("test:b");
    await w.dispatcher.idle(null, 2000);
    expect(w.seen.map((payload) => [payload.event, payload.from_model, payload.to_model])).toEqual([
      ["pre_model_switch", null, "test:a"],
      ["post_model_switch", null, "test:a"],
      ["pre_model_switch", "test:a", "test:b"],
      ["post_model_switch", "test:a", "test:b"],
    ]);
    expect(w.seen[2]).toMatchObject({ reason: ModelSwitchReason.SettingsUpdate, session_id: null, turn_id: null, session_type: "chat" });
    expect(w.seen[3]).toMatchObject({ offering_id: null, price_known: false });
  });

  test("a settings write that names the same model fires nothing", async () => {
    const w = await world();
    await w.setType("test:a");
    await w.dispatcher.idle(null, 2000);
    w.seen.length = 0;
    await w.setType("test:a");
    await w.dispatcher.idle(null, 2000);
    expect(w.seen).toEqual([]);
  });

  test("a turn that names another model than the previous turn's: per_call, in its session and turn", async () => {
    const w = await world();
    await w.send();
    const turnId = await w.send(ON("test:other"));
    expect(w.seen.map((payload) => payload.event)).toEqual(["pre_model_switch", "post_model_switch"]);
    expect(w.seen[0]).toMatchObject({
      from_model: "test:m",
      to_model: "test:other",
      reason: ModelSwitchReason.PerCall,
      session_id: w.session.id,
      tenant: "acme",
      turn_id: turnId,
      session_type: "chat",
    });
  });

  test("a first turn, and a turn on the same model, fire nothing", async () => {
    const w = await world();
    await w.send();
    await w.send();
    expect(w.seen).toEqual([]);
  });

  test("a turn picking up a changed ladder is a settings_update", async () => {
    const w = await world();
    await w.send();
    await w.setType("test:ladder");
    w.seen.length = 0;
    await w.send();
    expect(w.seen[0]).toMatchObject({ reason: ModelSwitchReason.SettingsUpdate, from_model: "test:m", to_model: "test:ladder" });
  });

  test("with no dispatcher the change is applied and nothing is fired", async () => {
    const w = await world(false);
    await w.send();
    await w.send(ON("test:other"));
    const written = await w.setType("test:a");
    expect(written.changed).toBe(true);
    expect((await w.uow.turns.get((await w.uow.turns.onTimeline(w.session.activeTimelineId as string, {})).at(-1)!.id))?.model).toBe("test:other");
    expect(w.seen).toEqual([]);
  });
});

describe("switchingModel", () => {
  test.each([
    [ModelSwitchReason.SettingsUpdate],
    [ModelSwitchReason.PerCall],
    [ModelSwitchReason.Fallback],
  ])("reason %s: pre then post, the change applied once, post with the offering and its price", async (reason) => {
    const w = await world();
    let applied = 0;
    const priced = createSessionEnv({
      uow: w.uow,
      clock: w.clock,
      hooks: w.dispatcher,
      client: { resolve: async () => ({ provider: {}, capabilities: {}, model: { providerId: "test", id: "b" }, pricing: {} }) } as never,
    });
    await switchingModel(priced, { sessionId: "s1", tenant: "acme", turnId: null, sessionType: "chat" }, { from: "test:a", to: "test:b", reason }, () =>
      void (applied += 1),
    );
    await w.dispatcher.idle(null, 2000);
    expect(applied).toBe(1);
    expect(w.seen.map((payload) => payload.event)).toEqual(["pre_model_switch", "post_model_switch"]);
    expect(w.seen[1]).toMatchObject({ reason, offering_id: "test:b", price_known: true });
  });
});
