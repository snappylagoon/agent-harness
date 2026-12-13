import { describe, expect, test } from "bun:test";

import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { AiAgent } from "@agent-harness/agent/Agent";
import type { AiRequestOptions } from "@agent-harness/agent/Agent";
import { MemoryRecall } from "@agent-harness/agent/default/nodes/Operations";
import { defaultGraph } from "@agent-harness/agent/default/graphs/Default";

import { HookEvent } from "@agent-harness/agent/hooks/index";
import type { HookPayload } from "@agent-harness/agent/hooks/index";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { AiAnswerSchema } from "@agent-harness/core/ask/index";
import { ScriptedGenerator, answer, toolCall } from "./EngineSupport";
import { USER, runtimeWithRuns } from "./harnessSupport";

const settle = async (ms = 30): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms));

const skill = AiSkillSchema.parse({ name: "style", description: "House style", template: "Be terse.", directory: "skills/style" });
const onDemand = AiSkillSchema.parse({
  name: "billing",
  description: "How billing works",
  template: "Billing instructions.",
  directory: "skills/billing",
  loading: "on_demand",
});

async function loaded(
  options: Partial<ConstructorParameters<typeof AiAgent>[1]>,
  script: ConstructorParameters<typeof ScriptedGenerator>,
  request: AiRequestOptions = {},
): Promise<HookPayload[]> {
  const agent = new AiAgent("support", { model: "test:m", client: new ScriptedGenerator(...script), ...options });
  const seen: HookPayload[] = [];
  agent.onHook(HookEvent.InstructionsLoaded, (payload) => void seen.push(payload));
  await agent.request("hi", request);
  await settle();
  return seen;
}

describe("instructions_loaded", () => {
  test("lists the agent's instructions, the skills and the recalled facts with their sizes, never the text", async () => {
    const seen = await loaded(
      { instructions: "Be kind.", skills: [skill, onDemand], settings: { tools: { enabled: [] } }, graph: defaultGraph().prepend(new MemoryRecall({ judge: false })) },
      [answer("ok")],
      { recall: { candidates: [{ id: "f1", kind: "fact", statement: "Billing runs on Fly.", relevance: null }], error: null } },
    );
    expect(seen).toHaveLength(1);
    const payload = seen[0] as unknown as { sources: { kind: string; name: string; chars: number }[]; chars: number; step: number };
    expect(payload.sources.map((s) => [s.kind, s.name])).toEqual([
      ["agent_spec", "support"],
      ["skill", "style"],
      ["skill", "available_skills"],
      [OPERATIONS["memory.recall"].id, OPERATIONS["memory.recall"].id],
    ]);
    expect(payload.sources[0]?.chars).toBe("Be kind.".length);
    expect(payload.chars).toBe(payload.sources.reduce((sum, s) => sum + s.chars, 0));
    expect(payload.step).toBe(1);
    expect(JSON.stringify(payload)).not.toContain("Be kind.");
  });

  test("a turn with no instructions, skills or recall emits nothing", async () => {
    expect(await loaded({}, [answer("ok")])).toEqual([]);
  });

  test("fires once for a turn of several model calls", async () => {
    const seen = await loaded({ instructions: "Be kind.", skills: [onDemand] }, [
      toolCall("skills", { input: { skill_name: "billing" } }),
      answer("done"),
    ]);
    expect(seen).toHaveLength(1);
  });

  test("with no hook registered the turn is the same", async () => {
    const agent = new AiAgent("support", { model: "test:m", client: new ScriptedGenerator(answer("ok")), instructions: "Be kind." });
    expect((await agent.request("hi")).status).toBe("completed");
  });
});

describe("instructions_loaded across a resume", () => {
  test("a turn that waits for a person and is resumed announced its instructions once, not once per resume", async () => {
    const { runtime } = runtimeWithRuns();
    const agent = new AiAgent("support", {
      model: "test:m",
      client: new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("Saved.")),
      instructions: "Be kind.",
      tools: runtime,
      settings: { wait: { suspend: true } },
    });
    const seen: HookPayload[] = [];
    agent.onHook(HookEvent.InstructionsLoaded, (payload) => void seen.push(payload));
    const suspended = await agent.request("note it", { caller: USER });
    await settle();
    expect(suspended.status).toBe("suspended");
    expect(seen).toHaveLength(1);
    if (suspended.suspension === null) {
      throw new Error("no suspension");
    }
    const resumed = await agent.resume(
      suspended.context?.messages ?? [],
      suspended.suspension,
      [AiAnswerSchema.parse({ askId: "approve:tu-1", by: "ana", at: new Date(), approved: true })],
      { caller: USER },
    );
    await settle();
    expect(resumed.status).toBe("completed");
    expect(seen).toHaveLength(1);
  });
});
