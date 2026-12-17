import { describe, expect, test } from "bun:test";

import { scopeBadge, skillLinkLabels, toolLinkLabel } from "@agent-harness/app/features/settings/ScriptBadges";

describe("the scope badge of a script tool or skill", () => {
  test.each([
    ["user", "user", "secondary"],
    ["project", "workspace", "outline"],
  ] as const)("%s shows %s", (scope, label, variant) => {
    expect(scopeBadge(scope)).toMatchObject({ label, variant });
  });
  test.each([[null], [undefined]])("%p shows nothing", (scope) => {
    expect(scopeBadge(scope)).toBeNull();
  });
});

describe("the link between a script tool and its skill", () => {
  test.each([
    [{ linkedSkill: "deploy" }, "deploy"],
    [{ linkedSkill: null }, null],
    [{ linkedSkill: "" }, null],
    [{}, null],
  ])("tool %p links to %p", (tool, name) => {
    expect(toolLinkLabel(tool)).toBe(name);
  });
  test.each([
    [{ linkedTools: ["script___a", "script___b"] }, ["script___a", "script___b"]],
    [{ linkedTools: [] }, []],
    [{}, []],
  ])("skill %p links to %p", (skill, names) => {
    expect(skillLinkLabels(skill)).toEqual([...names]);
  });
});
