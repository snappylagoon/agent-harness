import { describe, expect, test } from "bun:test";

import { draftMatches, matchMembers } from "@agent-harness/app/features/settings/ToolGroupEditor";
import { groupTools, sectionLabel } from "@agent-harness/app/features/settings/ToolGroups";

// The matching of members and the sections of the grouped Tools view.

const names = ["browser_open", "browser_click", "bash", "files___read", "Bash"];

describe("which tools a member matches", () => {
  test.each<[what: string, pattern: string, expected: string[]]>([
    ["a pattern with matches", "browser_*", ["browser_open", "browser_click"]],
    ["a pattern with none", "git_*", []],
    ["an exact name", "bash", ["bash"]],
    ["case matters", "BASH", []],
    ["one character", "browser_?lick", ["browser_click"]],
    ["a set", "browser_[oc]*", ["browser_open", "browser_click"]],
    ["a negated set", "[!b]ash", ["Bash"]],
    ["a name with a dot is literal", "files___rea.", []],
  ])("%s", (_what, pattern, expected) => {
    expect(matchMembers(pattern, names)).toEqual(expected);
  });

  test("per member, with the one that matches nothing flagged", () => {
    expect(draftMatches(["browser_*", "nope"], names)).toEqual([
      { member: "browser_*", matched: ["browser_open", "browser_click"], matchesNone: false },
      { member: "nope", matched: [], matchesNone: true },
    ]);
  });
});

const tool = (name: string, groups: string[], enabled = true, tokens = 100) => ({ name, groups, enabled, tokens });
const groups = [
  { id: "access:read", name: "read", kind: "derived" as const },
  { id: "web", name: "Web", kind: "custom" as const },
  { id: "plugin:p", name: "p", kind: "derived" as const },
];
const tools = [tool("a", ["web", "access:read"]), tool("b", ["web", "plugin:p"], false, 1500), tool("c", ["access:read"])];

describe("the sections", () => {
  test("custom first, then derived, a tool in each group it is in", () => {
    const sections = groupTools(tools, groups);
    expect(sections.map((s) => [s.id, s.tools.map((t) => t.name)])).toEqual([["web", ["a", "b"]], ["access:read", ["a", "c"]], ["plugin:p", ["b"]]]);
  });

  test("the counts and tokens of a section", () => {
    const [web] = groupTools(tools, groups);
    expect([web?.member_count, web?.enabled_count, web?.tokens]).toEqual([2, 1, 1600]);
  });

  test("a selected group keeps its section only", () => {
    expect(groupTools(tools, groups, "plugin:p").map((s) => s.id)).toEqual(["plugin:p"]);
  });

  test("a group with no tool is an empty section", () => {
    expect(groupTools([], groups.slice(1, 2))).toEqual([{ id: "web", name: "Web", kind: "custom", member_count: 0, enabled_count: 0, tokens: 0, tools: [] }]);
  });

  test("the heading", () => {
    expect(sectionLabel({ member_count: 5, enabled_count: 3, tokens: 1200 })).toBe("3 / 5 enabled, ~1.2k tokens");
  });
});
