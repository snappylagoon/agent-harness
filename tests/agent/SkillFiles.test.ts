import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { skillLookupRuntime } from "@agent-harness/agent/SkillResources";
import { skillsRuntime } from "@agent-harness/agent/SkillsTool";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import type { IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { CATALOG_TOOLS } from "@agent-harness/core";
import { readSkillText } from "@agent-harness/plugin-skills/Directory";
import { INTERNAL_SKILLS, INTERNAL_SKILL_FILES } from "@agent-harness/plugin-skills/Internal";

// The files a built-in skill attaches (references/, templates/) reach the model through `skills` and `skill_resource`.

const SKILLS_FOLDER = join(import.meta.dir, "../../config/skills");

const onDisk = (name: string): string[] =>
  [...new Bun.Glob("**/*").scanSync({ cwd: join(SKILLS_FOLDER, name), onlyFiles: true })]
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => path !== "SKILL.md")
    .sort();

const loaded = (name: string) =>
  readSkillText(INTERNAL_SKILLS[name] as string, `config/skills/${name}/SKILL.md`, `internal/${name}`, INTERNAL_SKILL_FILES[name] ?? {}).skill;

async function call(runtime: IAiToolRuntime, tool: string, input: Record<string, unknown>): Promise<string> {
  const outcome = await runtime.invoke(
    AiToolInvocationSchema.parse({ callId: "c", tool, input, enabled: aiToolListOf([tool]), conversationId: "11111111111141118111111111111111" }),
  );
  if (outcome.kind !== "completed") {
    throw new Error(`not completed: ${outcome.kind}`);
  }
  return outcome.output;
}

describe.each(Object.keys(INTERNAL_SKILLS))("the internal skill %s", (name) => {
  test("embeds every file of its folder, with the same text", () => {
    const skill = loaded(name);
    expect(Object.keys(skill.files).sort()).toEqual(onDisk(name));
    for (const path of onDisk(name)) {
      expect(skill.files[path]).toBe(readFileSync(join(SKILLS_FOLDER, name, path), "utf8"));
    }
  });

  test("the `skills` tool lists every file", async () => {
    const out = await call(skillsRuntime([loaded(name)]), "skills", { skill_name: name });
    for (const path of onDisk(name)) {
      expect(out).toContain(path);
    }
  });

  test("`skill_resource` returns each file", async () => {
    const skill = loaded(name);
    const runtime = skillLookupRuntime([skill]);
    for (const path of onDisk(name)) {
      const text = await call(runtime, CATALOG_TOOLS.SkillResource, { skill: name, path });
      expect(text.startsWith((skill.files[path] as string).slice(0, 40))).toBe(true);
    }
  });
});
