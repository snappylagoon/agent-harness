import { describe, expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { HookEvent } from "@agent-harness/agent/hooks/index";
import type { HookPayload } from "@agent-harness/agent/hooks/index";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { CATALOG_TOOLS } from "@agent-harness/core/CatalogNames";
import { AiRole } from "@agent-harness/core/Messages";
import { ScriptedGenerator, answer, chatToolMessageJson, toolCall } from "./EngineSupport";

const settle = async (ms = 30): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms));

const billing = AiSkillSchema.parse({
  name: "billing",
  description: "How billing works",
  template: "Billing instructions.",
  directory: "skills/billing",
  loading: "on_demand",
  files: { "rates.md": "x" },
});

/** A turn that calls the `skills` tool with `skillName`, with an observer on `user_prompt_expansion`. */
async function run(skillName: string | null, skills = [billing]) {
  const generator = new ScriptedGenerator(
    ...(skillName === null ? [answer("done")] : [toolCall("skills", { input: { skill_name: skillName } }), answer("done")]),
  );
  const agent = new AiAgent("a", { model: "test:m", client: generator, skills, settings: { tools: { enabled: [] } } });
  const seen: HookPayload[] = [];
  agent.onHook(HookEvent.UserPromptExpansion, (payload) => void seen.push(payload));
  const response = await agent.request("hi");
  await settle();
  return { response, seen, toolText: chatToolMessageJson(generator.requests[1]), generator };
}

describe("user_prompt_expansion", () => {
  test("a skill the model loads fires once with its name, kind, source, size and no argument values", async () => {
    const { response, seen } = await run("billing");
    expect(response.status).toBe("completed");
    expect(seen).toHaveLength(1);
    const body = `Billing instructions.\n\nFiles of this skill, for the code tools:\n- skills/billing/rates.md\n\nTo read one without a code tool, call \`${CATALOG_TOOLS.SkillResource}\` with this skill's name and the file's path.`;
    expect(seen[0]).toMatchObject({
      event: "user_prompt_expansion",
      turn_id: response.id,
      name: "billing",
      kind: "skill",
      source: "skills",
      size: body.length,
      argument_keys: [],
    });
  });

  test.each([
    ["a name that is no skill", "nope"],
    ["no skill asked for", null],
  ])("%s fires nothing", async (_label, skillName) => {
    const { seen } = await run(skillName);
    expect(seen).toEqual([]);
  });

  test("an observer never changes what the model reads", async () => {
    const withHook = await run("billing");
    const generator = new ScriptedGenerator(toolCall("skills", { input: { skill_name: "billing" } }), answer("done"));
    const bare = new AiAgent("a", { model: "test:m", client: generator, skills: [billing], settings: { tools: { enabled: [] } } });
    await bare.request("hi");
    const read = (g: ScriptedGenerator): string => chatToolMessageJson(g.requests[1]) ?? "undefined";
    expect(withHook.toolText).toBe(read(generator));
  });
});
