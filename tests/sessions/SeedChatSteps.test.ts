import { describe, expect, test } from "bun:test";

import { CHAT } from "@agent-harness/sessions/Seed";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { applySessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";
import { seedSessionTypes } from "@agent-harness/sessions/services/SessionSeed";
import { createSessionType } from "@agent-harness/sessions/services/SessionTypes";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { ann, freshEnv } from "./ServicesCSupport";

const EDITED = SessionConfigSchema.parse({ feedback: { collect: false } });

describe("the built-in chat settings", () => {
  test("the seed says maxSteps null", () => {
    expect(CHAT.config.agent?.budget).toEqual({ maxSteps: null });
  });

  const cases: [string, typeof EDITED, "unchanged" | "drifted" | "updated", unknown][] = [
    ["a type someone edited is left alone", EDITED, "drifted", undefined],
    ["a type already at the new seed is unchanged", CHAT.config, "unchanged", null],
    ["the previous seed is updated", CHAT.supersedes[0]!, "updated", null],
    ["the seed with the 120k limit drops it", CHAT.supersedes[1]!, "updated", null],
  ];
  test.each(cases)("%s", async (_name, before, outcome, steps) => {
    const { env } = await freshEnv(new ScriptedGenerator(answer("ok")));
    await createSessionType(env, { caller: ann, code: "chat", name: "Chat", description: "" }).catch(() => undefined);
    await applySessionTypeSettings(env, { caller: ann, code: "chat", config: before, runtime: CHAT.runtime, replace: true });
    const out = await seedSessionTypes(env, { caller: ann, definitions: [CHAT] });
    expect(out[outcome]).toEqual(["chat"]);
    const latest = await env.uow.sessionTypes.latestSettings("chat");
    expect(latest?.config.agent?.budget?.maxSteps).toBe(steps as never);
    expect(latest?.config.feedback?.collect).toBe(before === EDITED ? false : true);
    expect(latest?.config.operations?.compaction?.options?.summarize_over_tokens).toBeUndefined();
  });
});
