import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SkillRefused, loadSkillFolder } from "@agent-harness/plugin-skills/Directory";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A skill folder whose SKILL.md is `text`; the file's path. */
function skill(text: string): { folder: string; file: string } {
  const root = mkdtempSync(join(tmpdir(), "skill-"));
  dirs.push(root);
  const folder = join(root, "bad");
  mkdirSync(folder);
  const file = join(folder, "SKILL.md");
  writeFileSync(file, text);
  return { folder, file };
}

describe("a SKILL.md with a bad front matter", () => {
  test.each([
    ["not YAML", "---\nname: [unclosed\n---\nbody"],
    ["a field the skill refuses", "---\nname: ok\nparameters: [1]\n---\nbody"],
  ])("is a SkillRefused naming the file: %s", (_what, text) => {
    const { folder, file } = skill(text);
    let raised: unknown;
    try {
      loadSkillFolder(folder);
    } catch (error) {
      raised = error;
    }
    expect(raised).toBeInstanceOf(SkillRefused);
    expect((raised as SkillRefused).path).toBe(file);
    expect((raised as SkillRefused).message).toContain(file);
  });
});
