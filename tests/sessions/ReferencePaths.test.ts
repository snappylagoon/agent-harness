import { describe, expect, test } from "bun:test";

import { SessionConfigSchema, referencePathsOf } from "@agent-harness/sessions/records/Settings";
import { sessionConfigOverriddenBy } from "@agent-harness/sessions/records/Settings";
import { widenings } from "@agent-harness/sessions/SettingsGuard";
import { sessionConfigOf } from "@agent-harness/sessions/services/SessionSettings";
import { updateSessionSettings } from "@agent-harness/sessions/services/SessionSettings";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { ann } from "./ServicesCSupport";
import { callThenAnswer, childrenOfLead, delegateAgent, subAgentWorld } from "./SubAgentSupport";

const abs = process.platform === "win32" ? "C:\\ref\\a" : "/ref/a";
const abs2 = process.platform === "win32" ? "C:\\ref\\b" : "/ref/b";
const cfg = (config: object) => SessionConfigSchema.parse(config);

describe("referencePathsOf", () => {
  test.each([
    { name: "nothing set", paths: undefined, expected: [] },
    { name: "absolute paths kept", paths: [abs, abs2], expected: [abs, abs2] },
    { name: "duplicates once", paths: [abs, abs], expected: [abs] },
    { name: "relative dropped", paths: ["rel/x", abs], expected: [abs] },
  ])("$name", ({ paths, expected }) => {
    expect(referencePathsOf(cfg(paths === undefined ? {} : { references: { paths } }))).toEqual(expected);
  });
});

describe("reference paths and the running limit in the ladder", () => {
  test("a layer's list replaces the one below", () => {
    const merged = sessionConfigOverriddenBy(cfg({ references: { paths: [abs] } }), cfg({ references: { paths: [abs2] } }));
    expect(referencePathsOf(merged)).toEqual([abs2]);
  });

  test.each([
    { type: 2, over: 3, widened: true },
    { type: 2, over: 2, widened: false },
    { type: 2, over: 1, widened: false },
  ])("type $type, session $over: widened $widened", ({ type, over, widened }) => {
    const keys = widenings(cfg({ limits: { maxRunningDelegates: type } }), cfg({ limits: { maxRunningDelegates: over } }));
    expect(keys.includes("limits.maxRunningDelegates")).toBe(widened);
  });
});

describe("a delegate session's reference paths", () => {
  test("the child's effective config has the lead's paths", async () => {
    const world = await subAgentWorld(callThenAnswer("helper", "look"), () => [
      { name: "helper", description: "helps.", agent: delegateAgent("helper", new ScriptedGenerator(answer("ok"))) },
    ]);
    await updateSessionSettings(world.env, { caller: ann, sessionId: world.session.id, config: cfg({ references: { paths: [abs] } }) });
    await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    const child = (await childrenOfLead(world))[0]!;
    expect(referencePathsOf(await sessionConfigOf(world.env, child))).toEqual([abs]);
  });

  test("a lead with none gives the child no reference paths", async () => {
    const world = await subAgentWorld(callThenAnswer("helper", "look"), () => [
      { name: "helper", description: "helps.", agent: delegateAgent("helper", new ScriptedGenerator(answer("ok"))) },
    ]);
    await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go" });
    await world.uow.commit();
    const child = (await childrenOfLead(world))[0]!;
    expect(referencePathsOf(await sessionConfigOf(world.env, child))).toEqual([]);
  });
});
