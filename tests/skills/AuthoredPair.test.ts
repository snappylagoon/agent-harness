import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { IScriptToolsService, ISkillWriterService } from "@agent-harness/agent";
import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { skillToolsOf } from "@agent-harness/plugin-skills";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

const STATE_FOLDER = `.${HARNESS_NAME}`;

// `skills-authored` and `script-tools` in sync: the skill half (docs/TOOL_GROUPS.md, "Skills and tools in sync").

let kernel: IKernel;
let work = "";
let project = "";
let calls: string[] = [];
let failCreate = false;
let rereads = 0;

const fake = {
  turnTools: () => undefined,
  trustOf: () => "unknown",
  createTools: async (_scope: string, _root: string | null, tools: readonly { manifest: Record<string, unknown> }[], _author: unknown, skill: string | null) => {
    calls.push(`create:${tools.map((tool) => tool.manifest["name"]).join(",")}:${skill}`);
    if (failCreate) {
      throw new Error("tool refused");
    }
    return tools.map((tool) => String(tool.manifest["name"]));
  },
  deleteTools: async (_scope: string, _root: string | null, names: readonly string[]) => void calls.push(`delete:${names.join(",")}`),
  unlinkSkill: async (skill: string) => (calls.push(`unlink:${skill}`), ["say-hi"]),
} as unknown as IScriptToolsService;

beforeEach(async () => {
  work = mkdtempSync(join(tmpdir(), "skills-pair-"));
  project = join(work, "project");
  mkdirSync(project);
  calls = [];
  failCreate = false;
  rereads = 0;
  kernel = await bootHarness({ plugins: [{ id: "authored", module: "@agent-harness/plugin-skills/Authored", options: { directory: join(work, "skills"), projectRoot: project } }] as never });
  kernel.root.provide("script-tools" as never);
  kernel.root.set("script-tools" as never, fake as never);
  (kernel.root.get("skillsFiles") as { join(roots: string[], reread: () => void): void }).join([join(work, "spy")], () => void rereads++);
});
afterEach(async () => {
  await kernel.dispose();
  rmSync(work, { recursive: true, force: true });
});

const write = async (input: Record<string, unknown>): Promise<string> => String(await kernel.root.tools.get("skill_write")!.handler(input, {} as never));
const GOOD = { name: "greeter", description: "Greets.", body: "Say hi." };
const TOOL = { name: "say-hi", manifest: { description: "Says hi" }, source: "echo hi\n" };
const userFolder = (name: string): string => join(work, "skills", name);
const projectFolder = (name: string): string => join(project, STATE_FOLDER, "skills", name);
const writer = (): ISkillWriterService => kernel.root.get("skill-writer" as never) as unknown as ISkillWriterService;

describe("create with tools", () => {
  test("the tools are made first, then the skill lists them", async () => {
    await write({ ...GOOD, tools: [TOOL] });
    expect(calls).toEqual(["create:say-hi:greeter"]);
    expect(skillToolsOf(readFileSync(join(userFolder("greeter"), "SKILL.md"), "utf8"))).toEqual(["say-hi"]);
    expect(kernel.root.skills.has("greeter")).toBe(true);
  });

  test.each([
    ["the skill half fails", { files: { "../x": "no" } }, false, ["create:say-hi:greeter", "delete:say-hi"]],
    ["the tools half fails", {}, true, ["create:say-hi:greeter"]],
  ])("%s: all or nothing", async (_label, extra, fail, expected) => {
    failCreate = fail;
    await expect(write({ ...GOOD, tools: [TOOL], ...extra })).rejects.toThrow();
    expect(calls).toEqual(expected);
    expect(existsSync(userFolder("greeter"))).toBe(false);
    expect(kernel.root.skills.has("greeter")).toBe(false);
  });

  test("an edit refuses tools, and a missing service refuses a create", async () => {
    await write(GOOD);
    await expect(write({ op: "edit", name: "greeter", tools: [TOOL] })).rejects.toThrow("tool_write");
    kernel.root.set("script-tools" as never, undefined as never);
    await expect(write({ ...GOOD, name: "other", tools: [TOOL] })).rejects.toThrow("not mounted");
  });
});

describe("project scope", () => {
  test("writes under the project and registers live", async () => {
    await write({ ...GOOD, scope: "project" });
    expect(existsSync(join(projectFolder("greeter"), "SKILL.md"))).toBe(true);
    expect(kernel.root.skills.has("greeter")).toBe(true);
  });

  test("a name taken in the other scope is refused", async () => {
    await write(GOOD);
    await expect(write({ ...GOOD, scope: "project" })).rejects.toThrow("exists");
  });

  test("without a project the scope is refused", async () => {
    await kernel.dispose();
    kernel = await bootHarness({ plugins: [{ id: "authored", module: "@agent-harness/plugin-skills/Authored", options: { directory: join(work, "skills2"), projectRoot: null } }] as never });
    await expect(write({ ...GOOD, scope: "project" })).rejects.toThrow("no project");
  });
});

describe("files", () => {
  test("a file under scripts/ is written", async () => {
    await write({ ...GOOD, files: { "scripts/run.ts": "console.log(1)\n" } });
    expect(readFileSync(join(userFolder("greeter"), "scripts", "run.ts"), "utf8")).toBe("console.log(1)\n");
  });

  test.each([
    ["an escaping path", { "../x.txt": "x" }],
    ["an absolute path", { "/etc/x": "x" }],
    ["too many files", Object.fromEntries(Array.from({ length: 201 }, (_v, i) => [`f${i}.txt`, "x"]))],
  ])("%s is refused and nothing is left", async (_label, files) => {
    await expect(write({ ...GOOD, files })).rejects.toThrow();
    expect(existsSync(userFolder("greeter"))).toBe(false);
  });

  test("an edit adds a file and keeps the others", async () => {
    await write({ ...GOOD, files: { "a.txt": "a" } });
    await write({ op: "edit", name: "greeter", files: { "b.txt": "b" } });
    expect(existsSync(join(userFolder("greeter"), "a.txt"))).toBe(true);
    expect(existsSync(join(userFolder("greeter"), "b.txt"))).toBe(true);
  });
});

describe("delete and unlink", () => {
  test("delete removes the folder and clears the tool links", async () => {
    await write({ ...GOOD, tools: [TOOL] });
    const text = await write({ op: "delete", name: "greeter" });
    expect(calls).toContain("unlink:greeter");
    expect(text).toContain("say-hi");
    expect(existsSync(userFolder("greeter"))).toBe(false);
  });

  test("unlinkTool rewrites the tools list, and says false when it was not listed", async () => {
    await write({ ...GOOD, tools: [TOOL, { ...TOOL, name: "say-bye" }] });
    const input = { name: "say-hi", skill: "greeter", scope: "user" as const, projectRoot: null };
    expect(await writer().unlinkTool(input)).toEqual({ removed: true });
    expect(skillToolsOf(readFileSync(join(userFolder("greeter"), "SKILL.md"), "utf8"))).toEqual(["say-bye"]);
    expect(await writer().unlinkTool(input)).toEqual({ removed: false });
  });

  test("the service creates, tells and removes a skill", async () => {
    await writer().create({ scope: "user", projectRoot: null, name: "svc", description: "d", body: "b", tools: ["say-hi"], author: null });
    expect(writer().has("svc", "user", null)).toBe(true);
    await writer().remove({ scope: "user", projectRoot: null, name: "svc" });
    expect(writer().has("svc", "user", null)).toBe(false);
    expect(kernel.root.skills.has("svc")).toBe(false);
  });
});

describe("next turn", () => {
  test.each([
    ["create", async () => void (await write(GOOD)), true],
    ["edit", async () => void (await write(GOOD), await write({ op: "edit", name: "greeter", body: "New." })), true],
    ["delete", async () => void (await write(GOOD), await write({ op: "delete", name: "greeter" })), false],
  ])("%s: the list is read again", async (_label, act, listed) => {
    await act();
    expect(rereads).toBeGreaterThan(0);
    expect(kernel.root.skills.has("greeter")).toBe(listed);
  });
});
