import { describe, expect, test } from "bun:test";

import { AgentScope, parseAgentYaml } from "@agent-harness/core";
import type { AgentDefinition } from "@agent-harness/core";
import { exportAgent, exportSkill, redactSecretReferences } from "@agent-harness/plugin-agents/Export";
import { unzipSync } from "fflate";
import type { IInlineSkillSource } from "@agent-harness/plugin-agents/Export";

// What an exported agent file holds: machine-specific secret references become placeholder names, a skill that does not fit stays a reference, and
// no command, address or path is ever in the text.

const agent = { version: 1, agent: "alpha", description: "d", instructions: "i", skills: ["notes", { name: "big", hash: "0123456789ab" }, "gone"] } as unknown as AgentDefinition;

describe("redactSecretReferences", () => {
  test.each([
    ["a file reference", "use secret:file:C:/keys/api-token.txt now", "use secret:env:API_TOKEN now"],
    ["a database reference", "key secret:db:user/github_pat.", "key secret:env:GITHUB_PAT."],
    ["an env reference stays", "key secret:env:GITHUB_TOKEN", "key secret:env:GITHUB_TOKEN"],
  ])("%s", (_name, text, expected) => {
    expect(redactSecretReferences(text)).toBe(expected);
  });
});

describe("exportAgent", () => {
  const skills = (name: string): IInlineSkillSource | undefined =>
    name === "notes" ? { description: "Notes", body: "Token: secret:file:/home/me/.tok", files: { "a.md": "see secret:db:user/pat" } } : name === "big" ? { description: "Big", body: "x".repeat(3 * 1024 * 1024), files: {} } : undefined;

  test("without includeSkills the skills stay references", () => {
    const out = exportAgent(agent, { skill: skills });
    expect(out.inlined).toEqual([]);
    expect(out.yaml).toContain("notes");
  });

  test("with includeSkills a skill is inlined and redacted, one that does not fit or is missing is named", () => {
    const out = exportAgent(agent, { includeSkills: true, skill: skills });
    expect(out.inlined).toEqual(["notes"]);
    expect(out.omitted.map((one) => one.name)).toEqual(["big", "gone"]);
    expect(out.yaml).toContain("secret:env:TOK");
    expect(out.yaml).not.toMatch(/secret:(file|db)/);
    expect(parseAgentYaml(out.yaml, AgentScope.User).ok).toBe(true);
  });
});

describe("exportSkill", () => {
  const source: IInlineSkillSource = { description: "Notes", body: "Token: secret:file:/home/me/.tok", files: { "a.md": "see secret:db:user/pat" }, markdown: "---\nname: notes\ndescription: Notes\n---\nToken: secret:file:/home/me/.tok\n" };

  test("a zip holds <name>/SKILL.md as written and its files, with machine secret references made placeholders", () => {
    const out = exportSkill("notes", source, "zip");
    expect(out).toMatchObject({ fileName: "notes.zip", text: null });
    const files = Object.fromEntries(Object.entries(unzipSync(out.data!)).map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]));
    expect(Object.keys(files).sort()).toEqual(["notes/SKILL.md", "notes/a.md"]);
    expect(files["notes/SKILL.md"]).toContain("secret:env:TOK");
    expect(files["notes/a.md"]).toBe("see secret:env:PAT");
  });

  test("the inline form is what an agent file carries: pasted under skills: it is a valid agent", () => {
    const out = exportSkill("notes", source, "inline");
    expect(out).toMatchObject({ fileName: "notes.skill.yaml", data: null });
    const file = `version: 1\nagent: a\ndescription: d\ninstructions: i\nskills:\n${out.text!.replace(/^/gm, "  ")}`;
    expect(parseAgentYaml(file, AgentScope.User).ok).toBe(true);
  });

  test("a skill that does not fit the inline caps cannot be exported inline, and a zip still can", () => {
    const big = { ...source, body: "x".repeat(3 * 1024 * 1024), markdown: undefined };
    expect(() => exportSkill("big", big, "inline")).toThrow(/cannot be exported inline/);
    expect(exportSkill("big", big, "zip").data).not.toBeNull();
  });
});
