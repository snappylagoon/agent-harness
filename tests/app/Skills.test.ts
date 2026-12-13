import { describe, expect, test } from "bun:test";

import { BUILT_IN_GROUP, groupOf, groupSkills, looksLikeSource, notLoaded, trustLines } from "@agent-harness/app/features/settings/Skills";

// The pure part of the Skills tab of the settings (docs/MARKETPLACE.md, "The app").

describe("the skills in use", () => {
  test.each([
    ["release-notes", BUILT_IN_GROUP],
    ["writing-kit:edit-prose", "writing-kit"],
    [":odd", BUILT_IN_GROUP],
  ])("%s is listed under %s", (name, group) => {
    expect(groupOf({ name })).toBe(group);
  });

  test("are grouped with the host's own first, then the bundles by name, each group by name", () => {
    const grouped = groupSkills(["zeta:b", "house-style", "alpha:z", "zeta:a", "alpha:a"].map((name) => ({ name })));
    expect(grouped.map((one) => [one.group, one.skills.map((skill) => skill.name)])).toEqual([
      [BUILT_IN_GROUP, ["house-style"]],
      ["alpha", ["alpha:a", "alpha:z"]],
      ["zeta", ["zeta:a", "zeta:b"]],
    ]);
  });
});

describe("what a person reads before trusting", () => {
  const plain = { skills: 1, commands: 0, scripts: [], hooks: false, mcp: false, apps: false, agents: [] };

  test.each([
    ["one skill, nothing else", plain, ["1 skill and 0 commands."]],
    ["scripts are named, five at most", { ...plain, skills: 3, commands: 2, scripts: ["a.sh", "b.sh", "c.sh", "d.sh", "e.sh", "f.sh"] }, ["3 skills and 2 commands.", "6 script files that a skill could tell the model to run: a.sh, b.sh, c.sh, d.sh, e.sh, ...."]],
    ["what is not loaded is said", { ...plain, hooks: true, mcp: true }, ["1 skill and 0 commands.", "Also ships hooks, MCP servers, which this harness does not load."]],
    ["agents are listed with their skills and servers", { ...plain, agents: [{ name: "reviewer", description: "Reviews", skills: ["demo:style"], mcp: ["github"], instructions: "" }] }, ["1 skill and 0 commands.", "Agent reviewer: Reviews. Uses skills demo:style; MCP servers github (they arrive off)."]],
  ])("%s", (_name, contents, lines) => {
    expect(trustLines(contents)).toEqual(lines);
  });

  test("lists nothing as not loaded for a bundle that ships only skills", () => {
    expect(notLoaded(plain)).toEqual([]);
  });
});

test.each([
  ["", false],
  ["   ", false],
  ["owner/repo", true],
  ["C:\My Skills", true],
])("%p is %p as something to add", (text, expected) => {
  expect(looksLikeSource(text)).toBe(expected);
});
