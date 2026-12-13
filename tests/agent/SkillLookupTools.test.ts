import { describe, expect, test } from "bun:test";

import { SKILL_RESOURCE_PAGE_CHARS, SkillsTaken, skillLookupRuntime } from "@agent-harness/agent/SkillResources";
import { availableSkills, onDemand, skillsRuntime } from "@agent-harness/agent/SkillsTool";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import type { IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { CATALOG_TOOLS } from "@agent-harness/core";

const skill = (name: string, extra: Record<string, unknown> = {}) =>
  AiSkillSchema.parse({ name, description: `${name} skill`, template: "body", directory: `/s/${name}`, loading: "on_demand", ...extra });

const pdf = skill("pdf", {
  description: "Read PDFs",
  whenToUse: "when a PDF comes up",
  files: {
    "references/forms.md": "form notes",
    "scripts/fill.py": "print('x')",
    "assets/logo.png": "\u0000PNG",
    "references/long.md": "a".repeat(SKILL_RESOURCE_PAGE_CHARS + 10),
  },
});
const docx = skill("docx", { description: "Word files" });
const hidden = skill("secret", { disableModelInvocation: true });

async function call(runtime: IAiToolRuntime, tool: string, input: Record<string, unknown>): Promise<string> {
  const outcome = await runtime.invoke(
    AiToolInvocationSchema.parse({ callId: "c", tool, input, enabled: aiToolListOf([tool]), conversationId: "11111111111141118111111111111111" }),
  );
  if (outcome.kind !== "completed") {
    throw new Error(`not completed: ${outcome.kind}`);
  }
  return outcome.output;
}

const lookup = skillLookupRuntime(onDemand([pdf, docx, hidden]));
const listed = async (input: Record<string, unknown>, runtime: IAiToolRuntime = lookup) =>
  (JSON.parse(await call(runtime, CATALOG_TOOLS.ListSkills, input)) as { skills: { name: string; description: string; resources: Record<string, number>; loaded: boolean }[] }).skills;

describe("list_skills", () => {
  test.each([
    ["no query: sorted by name, without a kept-back skill", {}, ["docx", "pdf"]],
    ["a query matches the description, case-insensitively", { query: "WORD" }, ["docx"]],
    ["a query matches the name", { query: "pd" }, ["pdf"]],
    ["offset and limit page the list", { offset: 1, limit: 1 }, ["pdf"]],
  ])("%s", async (_name, input, names) => {
    expect((await listed(input)).map((s) => s.name)).toEqual(names);
  });

  test("a row has the description with when_to_use, the resource count by kind", async () => {
    const [row] = await listed({ query: "pdf" });
    expect(row).toMatchObject({ description: "Read PDFs when a PDF comes up", resources: { reference: 2, asset: 1, script: 1 }, loaded: false });
  });

  test("a skill the model took with `skills` is loaded", async () => {
    const taken = new SkillsTaken();
    await call(skillsRuntime([pdf], taken), "skills", { skill_name: "pdf" });
    expect((await listed({ query: "pdf" }, skillLookupRuntime([pdf], taken)))[0]?.loaded).toBe(true);
  });
});

describe("skill_resource", () => {
  const read = (input: Record<string, unknown>) => call(lookup, CATALOG_TOOLS.SkillResource, { skill: "pdf", ...input });

  test("without a path it lists path, kind and size", async () => {
    const { resources } = JSON.parse(await read({})) as { resources: { path: string; kind: string; size: number }[] };
    expect(resources).toContainEqual({ path: "scripts/fill.py", kind: "script", size: 10 });
    expect(resources).toContainEqual({ path: "assets/logo.png", kind: "asset", size: 4 });
  });

  test.each([
    ["a reference, for a skill never loaded", "references/forms.md", "form notes"],
    ["a script, as text", "scripts/fill.py", "print('x')"],
  ])("%s", async (_name, path, text) => {
    expect(await read({ path })).toBe(text);
  });

  test("a long file comes in pages, with a note for the next", async () => {
    const first = await read({ path: "references/long.md" });
    expect(first).toContain(`call again with offset ${SKILL_RESOURCE_PAGE_CHARS}`);
    expect(await read({ path: "references/long.md", offset: SKILL_RESOURCE_PAGE_CHARS })).toBe("a".repeat(10));
  });

  test("a non-text asset is listed with its size and no content", async () => {
    expect(await read({ path: "assets/logo.png" })).toContain("not text (asset, 4 bytes)");
  });

  test.each([
    ["an unknown skill names the ones that exist", { skill: "nope" }, "Available: docx, pdf"],
    ["an unknown path names the nearest", { path: "forms.md" }, "Nearest: references/forms.md"],
    ["a path out of the directory is refused", { path: "../docx/SKILL.md" }, "refused"],
    ["an absolute path is refused", { path: "/etc/passwd" }, "refused"],
  ])("%s", async (_name, input, text) => {
    expect(await read(input)).toContain(text);
  });
});

describe("the skills tool and its listing", () => {
  test("the result points at skill_resource beside the file list", async () => {
    const out = await call(skillsRuntime([pdf]), "skills", { skill_name: "pdf" });
    expect(out).toContain(`call \`${CATALOG_TOOLS.SkillResource}\``);
  });

  test("the listing is sorted by name and carries the resource count", () => {
    const text = availableSkills([pdf, docx]);
    expect(text.indexOf("<name>docx</name>")).toBeLessThan(text.indexOf("<name>pdf</name>"));
    expect(text).toContain("<resources>2 reference, 1 asset, 1 script</resources>");
  });
});
