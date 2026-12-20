import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent/Agent";
import { skillsRuntime } from "@agent-harness/agent/SkillsTool";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import type { IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { readSkillText } from "@agent-harness/plugin-skills/Directory";
import { INTERNAL_SKILLS, INTERNAL_SKILL_FILES } from "@agent-harness/plugin-skills/Internal";
import { ScriptedGenerator, answer, chatToolResults, toolCall } from "./EngineSupport";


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

  test("`skills` op file returns each file", async () => {
    const skill = loaded(name);
    const runtime = skillsRuntime([skill]);
    for (const path of onDisk(name)) {
      const text = await call(runtime, "skills", { op: "file", skill_name: name, path });
      expect(text.startsWith((skill.files[path] as string).slice(0, 40))).toBe(true);
    }
  });
});

test.each([
  ["agha-research", "Answer a question from cited sources", "Research workflow"],
  ["agha-code-review", "Review code, a diff, or a pull request", "Code review workflow"],
])("Assistant can open the shipped %s index and fetch its workflow separately", async (name, task, heading) => {
  const generator = new ScriptedGenerator(
    toolCall("skills", { id: "index", input: { skill_name: name } }),
    toolCall("skills", { id: "reference", input: { op: "file", skill_name: name, path: "references/workflow.md" } }),
    answer("Done"),
  );
  const agent = new AiAgent("assistant", { model: "test:m", client: generator, progressive: true, skills: [loaded("agha"), loaded(name)] });
  await agent.request(task);
  const first = JSON.stringify(generator.requests[0]!.messages);
  expect(first).toContain(task);
  expect(first).toContain(`| ${task} | \`${name}\` |`);
  const index = chatToolResults(generator.requests[1]!).join("\n");
  expect(index).toContain("references/workflow.md");
  expect(index).not.toContain(`# ${heading}`);
  expect(chatToolResults(generator.requests[2]!).join("\n")).toContain(`# ${heading}`);
});
