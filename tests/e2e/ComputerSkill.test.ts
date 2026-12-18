import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { COMPUTER_TOOL_NAMES, parseAgentYaml } from "@agent-harness/core";
import { readSkillText } from "@agent-harness/plugin-skills/Directory";
import { INTERNAL_SKILLS } from "@agent-harness/plugin-skills/Internal";

import { COMPUTER_AGENT_NAME, COMPUTER_SKILL_NAME, REFUSAL_CODES, openLoop, refusedClick, scriptedTurn } from "./ComputerSkill";
import type { Step } from "./ComputerSkill";

// The skill computer-requests and the agent computer-operator on the fake engine: no model, no desktop (the live proof is pending for a person).

const ROOT = join(import.meta.dir, "../..");

describe("the skill and the agent", () => {
  test("the skill is in the internal registry and names every computer tool", () => {
    const text = INTERNAL_SKILLS[COMPUTER_SKILL_NAME]!;
    const { skill, warnings } = readSkillText(text, `config/skills/${COMPUTER_SKILL_NAME}/SKILL.md`, `internal/${COMPUTER_SKILL_NAME}`, {});
    expect([skill.name, skill.loading, warnings]).toEqual([COMPUTER_SKILL_NAME, "on_demand", []]);
    for (const tool of COMPUTER_TOOL_NAMES) expect(text).toContain(tool);
  });

  test("the agent computer-operator carries the skill", () => {
    const agent = parseAgentYaml(readFileSync(join(ROOT, "config/agents", `${COMPUTER_AGENT_NAME}.agent.yaml`), "utf8"));
    expect(agent.ok && agent.definition.skills).toEqual([{ name: COMPUTER_SKILL_NAME }]);
  });
});

describe("the scripted loop on the fake engine", () => {
  test("runs the eight tools in order, each with its expected view", async () => {
    const loop = await openLoop();
    try {
      const steps: Step[] = [];
      for await (const one of scriptedTurn(loop)) steps.push(one);
      expect(steps.map((one) => one.tool)).toEqual([...COMPUTER_TOOL_NAMES]);
      expect(steps.filter((one) => !one.ok)).toEqual([]);
    } finally {
      await loop.dispose();
    }
  });

  test("the engine acted on the click, the typed text and the key", async () => {
    const loop = await openLoop();
    try {
      for await (const _one of scriptedTurn(loop)) { /* run to the end */ }
      expect(loop.engine.acted.map((action) => action.kind)).toEqual(["click", "type", "key"]);
    } finally {
      await loop.dispose();
    }
  });
});

describe("a refused drive action", () => {
  test.each(REFUSAL_CODES)("%s ends the click as refused with its code", async (code) => {
    const text = await refusedClick(code);
    expect(text).toContain('"outcome":"refused"');
    expect(text).toContain(code);
  });
});
