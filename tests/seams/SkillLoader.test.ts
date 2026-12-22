import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { aiSkillRender } from "@agent-harness/agent/skills/Skill";
import { SKILL_FILE_LIMITS, SkillRefused, readSkillFolder } from "@agent-harness/plugin-skills/Directory";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function folderOf(name: string, files: Record<string, string | Uint8Array>): string {
  const root = mkdtempSync(join(tmpdir(), "skill-loader-"));
  dirs.push(root);
  const folder = join(root, name);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  return folder;
}

const skillMd = (front: string, body = "Do the thing."): Record<string, string> => ({ "SKILL.md": `---\n${front}\n---\n${body}\n` });

describe("a skill body", () => {
  test.each([
    ["a shell variable", "Run `echo $HOME`."],
    ["a positional", "Pass $1 and $2 on."],
    ["a lone dollar", "It costs 5$ ."],
    ["a brace", "Use ${CLAUDE_SKILL_DIR}/run.sh."],
  ])("is literal text with %s", (_what, body) => {
    const { skill } = readSkillFolder(folderOf("lit", skillMd("description: d", body)));
    expect(aiSkillRender(skill)).toBe(body);
  });

  test("is a template when the front matter declares parameters", () => {
    const { skill } = readSkillFolder(folderOf("tpl", skillMd("description: d\nparameters:\n  - name: who", "Hello $who, $$5.")));
    expect(aiSkillRender(skill, { who: "Ada" })).toBe("Hello Ada, $5.");
  });
});

describe("allowed-tools", () => {
  test.each([
    ["a space separated string", "allowed-tools: Read Grep Bash(git *)", ["Read", "Grep", "Bash(git", "*)"]],
    ["a comma separated string", "allowed-tools: Read, Grep", ["Read", "Grep"]],
    ["a list", "allowed-tools:\n  - Read\n  - Grep", ["Read", "Grep"]],
  ])("is read as %s", (_what, front, expected) => {
    expect(readSkillFolder(folderOf("tools", skillMd(front))).skill.allowedTools).toEqual(expected);
  });

  test("that is neither a string nor a list is refused, naming the file", () => {
    const folder = folderOf("tools", skillMd("allowed-tools: 3"));
    expect(() => readSkillFolder(folder)).toThrow(SkillRefused);
    expect(() => readSkillFolder(folder)).toThrow(join(folder, "SKILL.md"));
  });
});

describe("front matter fields", () => {
  test("when_to_use, argument-hint, user-invocable, compatibility and metadata are read", () => {
    const front = "description: d\nwhen_to_use: on a release\nargument-hint: <tag>\nuser-invocable: false\ncompatibility:\n  tool: git\nmetadata:\n  owner: me";
    const { skill, warnings } = readSkillFolder(folderOf("rel", skillMd(front)));
    expect(readSkillFolder(folderOf("texted", skillMd("description: d\ncompatibility: Requires git and docker"))).skill.compatibility).toBe("Requires git and docker");
    expect(readSkillFolder(folderOf("versioned", skillMd("description: d\nversion: 0.1.0"))).warnings).toEqual([]);
    expect(skill).toMatchObject({ whenToUse: "on a release", argumentHint: "<tag>", userInvocable: false, compatibility: { tool: "git" }, metadata: { owner: "me" } });
    expect(warnings).toEqual([]);
  });

  test("the fields other tools' skills carry are no warning, and fields nothing reads are one warning together", () => {
    const quiet = "description: d\nversion: 1\nauthor: me\nplatforms: [macos]\ntags: [a]\ndependencies: [x]\nprerequisites: [y]";
    expect(readSkillFolder(folderOf("quiet", skillMd(quiet))).warnings).toEqual([]);
    const warnings = readSkillFolder(folderOf("loud", skillMd("description: d\ncolour: red\nshape: round"))).warnings;
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain('"colour", "shape" are not skill fields and are ignored');
  });

  test.each([
    ["a list", "hidden_when_tools_loaded:\n  - read_file\n  - grep", ["read_file", "grep"]],
    ["absent", "description: d", []],
  ])("hidden_when_tools_loaded, %s, is read", (_what, front, expected) => {
    const { skill, warnings } = readSkillFolder(folderOf("hid", skillMd(`description: d\n${front}`)));
    expect(skill.hiddenWhenToolsLoaded).toEqual(expected);
    expect(warnings).toEqual([]);
  });

  test.each([
    ["a text", "hidden_when_tools_loaded: grep"],
    ["a list with a number", "hidden_when_tools_loaded:\n  - 3"],
  ])("hidden_when_tools_loaded as %s warns and is ignored", (_what, front) => {
    const { skill, warnings } = readSkillFolder(folderOf("hidbad", skillMd(`description: d\n${front}`)));
    expect(skill.hiddenWhenToolsLoaded).toEqual([]);
    expect(warnings.map((warning) => warning.message).join("\n")).toContain('"hidden_when_tools_loaded" is not a list of tool names');
  });

  test.each([
    ["one not supported yet", "hooks: {}", 'front matter "hooks" is not supported yet'],
    ["a context that is not fork", "context: inline", 'only "fork" is supported'],
    ["an unknown one", "colour: red", 'front matter "colour" is not a skill field'],
    ["a name that is not the folder's", "name: Other_Name", "is not the folder's name"],
  ])("a warning for %s", (_what, front, message) => {
    const { warnings } = readSkillFolder(folderOf("warned", skillMd(front)));
    expect(warnings.map((warning) => warning.message).join("\n")).toContain(message);
  });
});

describe("fork and paths", () => {
  test("context: fork, agent and paths (a comma separated string or a list) are read", () => {
    const forked = readSkillFolder(folderOf("forked", skillMd("description: d\ncontext: fork\nagent: reviewer\npaths: src/**/*.ts, docs/*.md")));
    expect(forked.skill).toMatchObject({ forked: true, agent: "reviewer", paths: ["src/**/*.ts", "docs/*.md"] });
    expect(forked.warnings).toEqual([]);
    expect(readSkillFolder(folderOf("listed", skillMd("description: d\npaths:\n  - a/*\n  - b/*"))).skill.paths).toEqual(["a/*", "b/*"]);
  });

  test("paths that are neither a string nor a list are refused", () => {
    expect(() => readSkillFolder(folderOf("bad", skillMd("paths: 3")))).toThrow(SkillRefused);
  });
});

describe("attached files", () => {
  test("are read with / paths, the SKILL.md left out", () => {
    const { skill, warnings } = readSkillFolder(
      folderOf("kit", { ...skillMd("description: d"), "scripts/run.sh": "echo hi\n", "references/deep/a.md": "# a\n", "node_modules/x/y.js": "no" }),
    );
    expect(skill.files).toEqual({ "references/deep/a.md": "# a\n", "scripts/run.sh": "echo hi\n" });
    expect(warnings).toEqual([]);
  });

  test.each([
    ["binary", "logo.bin", new Uint8Array([0xff, 0xfe, 0x00, 0x80]), "not UTF-8 text"],
    ["over the file cap", "big.txt", "x".repeat(SKILL_FILE_LIMITS.fileBytes + 1), "is over"],
  ])("a %s file is left out and named", (_what, name, content, why) => {
    const { skill, warnings } = readSkillFolder(folderOf("kit", { ...skillMd("description: d"), [name]: content }));
    expect(skill.files).toEqual({});
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain(why);
    expect(warnings[0]?.path).toContain(name);
  });

  test("a symbolic link is left out and named", () => {
    const folder = folderOf("kit", { ...skillMd("description: d"), "real.txt": "x" });
    try {
      symlinkSync(join(folder, "real.txt"), join(folder, "link.txt"));
    } catch {
      return;
    }
    const { skill, warnings } = readSkillFolder(folder);
    expect(Object.keys(skill.files)).toEqual(["real.txt"]);
    expect(warnings.map((warning) => warning.message).join("\n")).toContain("a symbolic link");
  });
});
