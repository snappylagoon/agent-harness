import { describe, expect, test } from "bun:test";

import { skillHidden, visibleSkills } from "@agent-harness/agent/SkillsTool";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";

const skill = (hiddenWhenToolsLoaded?: readonly string[]) =>
  AiSkillSchema.parse({ name: "files", description: "d", template: "t", directory: "/s/files", loading: "on_demand", ...(hiddenWhenToolsLoaded === undefined ? {} : { hiddenWhenToolsLoaded }) });

describe("skillHidden", () => {
  test.each([
    { name: "no tool loaded", named: ["a", "b"], loaded: [], hidden: false },
    { name: "some of the tools loaded", named: ["a", "b"], loaded: ["a"], hidden: false },
    { name: "all the tools loaded", named: ["a", "b"], loaded: ["a", "b"], hidden: true },
    { name: "all loaded, with extra tools", named: ["a", "b"], loaded: ["a", "b", "c"], hidden: true },
    { name: "an empty field", named: [], loaded: ["a"], hidden: false },
    { name: "an absent field", named: undefined, loaded: ["a"], hidden: false },
  ])("$name", ({ named, loaded, hidden }) => {
    expect(skillHidden(skill(named), new Set(loaded))).toBe(hidden);
  });

  test("a tool that loads later hides the skill, and one that is gone shows it again", () => {
    const only = [skill(["a"])];
    expect(visibleSkills(only, new Set())).toHaveLength(1);
    expect(visibleSkills(only, new Set(["a"]))).toHaveLength(0);
    expect(visibleSkills(only, new Set())).toHaveLength(1);
  });
});
