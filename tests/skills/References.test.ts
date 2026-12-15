import { describe, expect, test } from "bun:test";

import { SkillReferenceSource, SkillReferenceStatus } from "@agent-harness/core";
import { countBroken, resolveSkillReferences } from "@agent-harness/plugin-skills/References";
import type { ISkillReferenceInput } from "@agent-harness/plugin-skills/References";

const registry = [
  { name: "browser_open", server: null, plugin: "browser", enabled: true },
  { name: "bash", server: null, plugin: "shell", enabled: false },
  { name: "gh___search", server: "gh", plugin: null, enabled: true },
  { name: "gl___search", server: "gl", plugin: null, enabled: true },
  { name: "off___ping", server: "off", plugin: null, enabled: true },
];
const servers = [
  { id: "gh", enabled: true },
  { id: "gl", enabled: true },
  { id: "off", enabled: false },
];
const skill = (allowedTools: string[] | null, body = "", own: string[] = []): ISkillReferenceInput => ({ allowedTools, body, tools: own.map((name) => ({ name })) });
const { Found, Disabled, Missing, Ambiguous } = SkillReferenceStatus;
const { Declared, Detected, Own } = SkillReferenceSource;

describe("resolveSkillReferences", () => {
  const declared: [string, string, SkillReferenceStatus][] = [
    ["found", "browser_open", Found],
    ["disabled tool", "bash", Disabled],
    ["disabled by its server", "off___ping", Disabled],
    ["missing", "nope", Missing],
    ["ambiguous bare name", "search", Ambiguous],
    ["pattern with matches", "gh___*", Found],
    ["pattern with none", "zz*", Missing],
  ];
  test.each(declared)("declared %s", (_label, name, status) => {
    const [ref] = resolveSkillReferences(skill([name]), registry, servers).tools;
    expect(ref).toMatchObject({ name, source: Declared, status });
  });

  test("an ambiguous name lists its candidates and is never guessed", () => {
    const [ref] = resolveSkillReferences(skill(["search"]), registry, servers).tools;
    expect(ref?.candidates).toEqual(["gh___search", "gl___search"]);
  });

  test("a scope without the tool makes it disabled", () => {
    const [ref] = resolveSkillReferences(skill(["browser_open"]), registry, servers, { enabledTools: new Set() }).tools;
    expect(ref?.status).toBe(Disabled);
  });

  const bodies: [string, string, string[]][] = [
    ["a backtick span", "use `browser_open` now", ["browser_open"]],
    ["a code fence", "```\nbrowser_open --x\n```", ["browser_open"]],
    ["a longer word after", "foo_browser_open_x", []],
    ["a longer word before", "xbrowser_open", []],
  ];
  test.each(bodies)("detected in %s", (_label, body, names) => {
    const found = resolveSkillReferences(skill(null, body), registry, servers).tools.map((tool) => tool.name);
    expect(found).toEqual(names);
  });

  test("a declared tool is not repeated as detected, and a server id is detected", () => {
    const refs = resolveSkillReferences(skill(["browser_open"], "browser_open and gh, off, zz"), registry, servers);
    expect(refs.tools.map((tool) => [tool.name, tool.source])).toEqual([["browser_open", Declared]]);
    expect(refs.mcp_servers).toEqual([
      { id: "gh", source: Detected, status: Found },
      { id: "off", source: Detected, status: Disabled },
    ]);
  });

  test("own tools are listed as own", () => {
    const refs = resolveSkillReferences(skill(null, "", ["run_it"]), registry, servers);
    expect(refs.tools).toMatchObject([{ name: "run_it", source: Own, status: Found }]);
  });

  test("countBroken counts what is not found", () => {
    expect(countBroken(resolveSkillReferences(skill(["bash", "nope", "search", "browser_open"], "off"), registry, servers))).toBe(4);
  });
});
