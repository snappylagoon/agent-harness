import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiSkillSchema } from "@agent-harness/agent";
import { SKILL_LISTING_LIMITS, availableSkills } from "@agent-harness/agent/SkillsTool";
import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { claudeSkillRoots, shadowSkills, skillHash } from "@agent-harness/plugin-skills/Directory";
import type { INamedSkillRead } from "@agent-harness/plugin-skills/Directory";

// Skill roots, precedence, the listing budget and the hash (docs/specs/SKILLS_AND_MARKETPLACE_PLAN.md, S3).

const dirs: string[] = [];
const kernels: IKernel[] = [];

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "skill-roots-"));
  dirs.push(dir);
  return dir;
};

const skillIn = (root: string, name: string, body: string): void => {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} skill\n---\n${body}`);
};

const aSkill = (name: string, extra: Record<string, unknown> = {}) => AiSkillSchema.parse({ name, description: `${name} skill`, template: "body", directory: `/s/${name}`, loading: "on_demand", ...extra });

describe("Claude Code's skill folders", () => {
  test("are not read unless asked for", () => {
    expect(claudeSkillRoots(undefined)).toEqual([]);
  });

  test("are the person's, then the project's, then those below it, and only the ones that exist", () => {
    const home = temp();
    const project = temp();
    mkdirSync(join(home, ".claude", "skills"), { recursive: true });
    mkdirSync(join(project, ".claude", "skills"), { recursive: true });
    mkdirSync(join(project, "apps", "web", ".claude", "skills"), { recursive: true });
    mkdirSync(join(project, "node_modules", "dep", ".claude", "skills"), { recursive: true });
    expect(claudeSkillRoots({ home, project, nested: true })).toEqual([
      join(home, ".claude", "skills"),
      join(project, ".claude", "skills"),
      join(project, "apps", "web", ".claude", "skills"),
    ]);
    expect(claudeSkillRoots({ home, project })).toEqual([join(home, ".claude", "skills"), join(project, ".claude", "skills")]);
    expect(claudeSkillRoots({ home: join(home, "nowhere") })).toEqual([]);
  });
});

describe("two skills of one name", () => {
  const read = (folder: string, name: string): INamedSkillRead => ({ folder, skill: aSkill(name), warnings: [] });

  test("the first root wins and the other is named as shadowed", () => {
    const { kept, shadowed } = shadowSkills([read("/a/x", "x"), read("/b/x", "x"), read("/b/y", "y")]);
    expect(kept.map((one) => one.folder)).toEqual(["/a/x", "/b/y"]);
    expect(shadowed).toHaveLength(1);
    expect(shadowed[0]?.path).toBe(join("/b/x", "SKILL.md"));
    expect(shadowed[0]?.message).toContain(join("/a/x", "SKILL.md"));
  });

  test("a mounted plugin serves the configured folder's skill over Claude Code's", async () => {
    const own = temp();
    const home = temp();
    skillIn(own, "shared", "from the harness");
    skillIn(join(home, ".claude", "skills"), "shared", "from claude");
    skillIn(join(home, ".claude", "skills"), "only-claude", "claude only");
    const kernel = await bootHarness({ plugins: [{ id: "dir", module: "@agent-harness/plugin-skills/Directory", options: { directory: own, claude: { home } } }] as never });
    kernels.push(kernel);
    expect(kernel.root.skills.get("shared")?.render()).toBe("from the harness");
    expect(kernel.root.skills.get("only-claude")?.render()).toBe("claude only");
  });
});

describe("the on-demand listing", () => {
  test("a short list is as it was: a name and a description", () => {
    expect(availableSkills([aSkill("a")])).toContain("<skill><name>a</name><description>a skill</description></skill>");
  });

  test("a description is cut, and when_to_use is part of it", () => {
    const long = aSkill("long", { description: "d".repeat(SKILL_LISTING_LIMITS.descriptionChars * 2) });
    const text = availableSkills([long, aSkill("when", { whenToUse: "on a release" })]);
    expect(text).toContain("…</description>");
    expect(text).not.toContain("d".repeat(SKILL_LISTING_LIMITS.descriptionChars + 1));
    expect(text).toContain("when skill on a release");
  });

  test("past the total the next skills are names only, and past twice the total the rest are counted", () => {
    const many = Array.from({ length: 400 }, (_, i) => aSkill(`skill-${String(i).padStart(3, "0")}`, { description: "x".repeat(300) }));
    const text = availableSkills(many);
    expect(text).toContain("<skill><name>skill-000</name><description>");
    expect(text).toMatch(/<skill><name>skill-\d+<\/name><\/skill>/);
    expect(text).toMatch(/<more>\d+ more skills are not listed/);
    expect(text.length).toBeLessThan(SKILL_LISTING_LIMITS.totalChars * 2 + 1500);
  });
});

describe("the hash of a skill", () => {
  test("is 12 hex characters, the same for the same skill and another for another body or file", () => {
    const a = aSkill("a");
    expect(skillHash(a)).toMatch(/^[0-9a-f]{12}$/);
    expect(skillHash(aSkill("a"))).toBe(skillHash(a));
    expect(skillHash(aSkill("a", { template: "other" }))).not.toBe(skillHash(a));
    expect(skillHash(aSkill("a", { files: { "x.sh": "echo" } }))).not.toBe(skillHash(a));
  });
});
