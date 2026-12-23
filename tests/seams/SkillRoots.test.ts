import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiSkillSchema } from "@agent-harness/agent";
import { SKILL_LISTING_LIMITS, availableSkills } from "@agent-harness/agent/SkillsTool";
import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { claudeSkillRoots, externalSkillRoots, shadowSkills, skillHash } from "@agent-harness/plugin-skills/Directory";
import type { INamedSkillRead } from "@agent-harness/plugin-skills/Directory";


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

describe("the skill folders of other harnesses", () => {
  const sub = (base: string, path: string): string => join(base, ...path.split("/"));
  const rows: { name: string; project?: string[]; home?: string[]; codexHome?: boolean; sources?: ("dsh" | "claude")[]; expected: Record<string, string>; shadowed?: number }[] = [
    { name: "dsh alone", project: [".dsh/skills"], expected: { s: "dsh" } },
    { name: "agents alone", home: [".agents/skills"], expected: { s: "agents" } },
    { name: "codex alone, from CODEX_HOME", codexHome: true, expected: { s: "codex" } },
    { name: "antigravity alone, the older folder", home: [".gemini/antigravity/skills"], expected: { s: "antigravity" } },
    { name: "claude alone", project: [".claude/skills"], expected: { s: "claude" } },
    { name: "a missing root is skipped", project: [".dsh/skills"], home: [], expected: { s: "dsh" } },
    { name: "the project beats the person, dsh beats agents", project: [".agents/skills", ".dsh/skills"], home: [".claude/skills"], expected: { s: "dsh" } },
    { name: "a collision names the loser", project: [".dsh/skills", ".codex/skills"], expected: { s: "dsh" }, shadowed: 1 },
    { name: "sources limits the harnesses", project: [".dsh/skills", ".claude/skills"], sources: ["claude"], expected: { s: "claude" } },
  ];
  test.each(rows)("$name", async (row) => {
    const project = temp();
    const home = temp();
    const codexHome = join(temp(), "codex-data");
    mkdirSync(join(project, ".git"));
    for (const folder of row.project ?? []) {
      skillIn(sub(project, folder), "s", folder);
    }
    for (const folder of row.home ?? []) {
      skillIn(sub(home, folder), "s", folder);
    }
    if (row.codexHome === true) {
      skillIn(join(codexHome, "skills"), "s", "codex");
    }
    const external = { home, project, ...(row.codexHome === true ? { codexHome } : {}), ...(row.sources === undefined ? {} : { sources: row.sources }) };
    const kernel = await bootHarness({ plugins: [{ id: "dir", module: "@agent-harness/plugin-skills/Directory", options: { external } }] as never });
    kernels.push(kernel);
    const listed = kernel.root.skills.list();
    expect(Object.fromEntries(listed.map((one) => [one.id, (one.entry as { origin?: string }).origin]))).toEqual(row.expected);
    expect(externalSkillRoots(external).every((root) => root.dir.startsWith(project) || root.dir.startsWith(home) || root.dir.startsWith(codexHome))).toBe(true);
    if (row.shadowed !== undefined) {
      const shadowed = shadowSkills(externalSkillRoots(external).map((root) => ({ folder: join(root.dir, "s"), skill: aSkill("s"), warnings: [] })));
      expect(shadowed.shadowed).toHaveLength(row.shadowed);
      expect(shadowed.shadowed[0]?.message).toContain(join(project, ".dsh", "skills", "s", "SKILL.md"));
    }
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
  test("a short list is YAML: a name and a description", () => {
    const text = availableSkills([aSkill("a")]);
    expect(text).toContain("available_skills:\n  - name: a\n    description: a skill");
    expect(Bun.YAML.parse(text.split("\n\n")[0]!)).toEqual({
      available_skills: [{ name: "a", description: "a skill" }],
    });
  });

  test("a description is cut, empty descriptions are omitted, and when_to_use is part of it", () => {
    const long = aSkill("long", { description: "d".repeat(SKILL_LISTING_LIMITS.descriptionChars * 2) });
    const empty = aSkill("empty", { description: "" });
    const text = availableSkills([long, empty, aSkill("when", { whenToUse: "on a release" })]);
    const parsed = Bun.YAML.parse(text.split("\n\n")[0]!) as { available_skills: Array<{ name: string; description?: string }> };
    expect(parsed.available_skills.find((s) => s.name === "empty")).toEqual({ name: "empty" });
    expect(parsed.available_skills.find((s) => s.name === "long")?.description?.endsWith("…")).toBe(true);
    expect(text).not.toContain("d".repeat(SKILL_LISTING_LIMITS.descriptionChars + 1));
    expect(text).toContain("when skill on a release");
  });

  test("past the total the next skills are names only, and past twice the total the rest are counted", () => {
    const many = Array.from({ length: 1000 }, (_, i) => aSkill(`skill-${String(i).padStart(3, "0")}`, { description: "x".repeat(300) }));
    const text = availableSkills(many);
    const parsed = Bun.YAML.parse(text.split("\n\n")[0]!) as { available_skills: Array<{ name: string; description?: string }>; more?: string };
    expect(parsed.available_skills[0]).toEqual({ name: "skill-000", description: "x".repeat(300) });
    expect(parsed.available_skills.some((s) => s.description === undefined)).toBe(true);
    expect(parsed.more).toMatch(/^\d+ more skills are not listed/);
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
