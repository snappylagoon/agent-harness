import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { aiToolListEverything } from "@agent-harness/agent";
import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { skillToolsOf } from "@agent-harness/plugin-skills";
import { listedToolsOf } from "@agent-harness/plugin-script-tools/TurnToolsEntry";
import { ToolScope } from "@agent-harness/plugin-script-tools/Scopes";
import { ToolTrust, TrustVerdict } from "@agent-harness/plugin-script-tools/Trust";
import type { RunResult } from "@agent-harness/script-runner";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

const STATE_FOLDER = `.${HARNESS_NAME}`;

// `script-tools` and `skills-authored` mounted together: the tool half of "Skills and tools in sync" (docs/SCRIPT_TOOLS.md, "Skill link").

let kernel: IKernel;
let work = "";
let project = "";
const finished: RunResult = { status: "finished", envelope: { ok: true, text: "x", files: [] }, unstructured: false, text: "x", cutBytes: 0, durationMs: 1, stderrTail: "" };

beforeEach(async () => {
  work = mkdtempSync(join(tmpdir(), "tools-skill-"));
  project = join(work, "project");
  mkdirSync(project);
  kernel = await bootHarness({
    plugins: [
      { id: "script-tools", module: "@agent-harness/plugin-script-tools/Tools", options: { userDir: join(work, "tools"), trustFile: join(work, "trust.json"), projectRoot: project, runner: async () => finished } },
      { id: "authored", module: "@agent-harness/plugin-skills/Authored", options: { directory: join(work, "skills"), projectRoot: project } },
    ] as never,
  });
});
afterEach(async () => {
  await kernel.dispose();
  rmSync(work, { recursive: true, force: true });
});

const call = async (tool: string, input: Record<string, unknown>): Promise<string> => String(await kernel.root.tools.get(tool)!.handler(input, {} as never));
const schema = { type: "object", properties: {}, additionalProperties: false };
const manifest = { description: "Says hi", interpreter: "bash", args_schema: schema, permissions: { access: "read", network: false } };
const SKILL = { name: "greeter", description: "Greets.", body: "Say hi with the tool." };
const pair = (scope = "user", skill: Record<string, unknown> = SKILL, name = "say-hi") => call("tool_write", { op: "create", name, scope, manifest, source: "echo hi\n", skill });
const toolDir = (scope: string, name = "say-hi"): string => (scope === "user" ? join(work, "tools", name) : join(project, STATE_FOLDER, "tools", name));
const skillDir = (scope: string): string => (scope === "user" ? join(work, "skills", "greeter") : join(project, STATE_FOLDER, "skills", "greeter"));
const toolJson = (scope: string, name = "say-hi"): { skill?: string; version: number } => JSON.parse(readFileSync(join(toolDir(scope, name), "tool.json"), "utf8"));
const turnTools = async (sessionId = "00000000-0000-0000-0000-000000000001") => {
  const row = kernel.root.turnTools.list().find((one) => one.id.endsWith("script_tools"))!;
  return (await row.entry.factory({ id: sessionId }, undefined as never, new AbortController().signal))?.tools;
};
const userRoots = (): { userDir: string; projectRoot: string | null } => ({ userDir: join(work, "tools"), projectRoot: null });
/** The trust file's verdict on the user tool "say-hi" as it is on disk now; null when the tool is gone. */
const userVerdict = (): string | null => {
  const file = join(toolDir("user"), "tool.json");
  return existsSync(file) ? new ToolTrust(join(work, "trust.json")).trustOf(ToolScope.user, null, "say-hi", (JSON.parse(readFileSync(file, "utf8")) as { sha256: string }).sha256) : null;
};
const offered = async (): Promise<string[]> => {
  const runtime = await turnTools();
  return runtime === undefined ? [] : (await runtime.tools(aiToolListEverything())).map((spec) => spec.tool.name);
};

describe("the pair", () => {
  test.each(["user", "project"])("create in the %s scope writes both folders and links both sides", async (scope) => {
    const result = JSON.parse(await pair(scope));
    expect(result.skill).toEqual({ name: "greeter", scope });
    expect(toolJson(scope).skill).toBe("greeter");
    expect(skillToolsOf(readFileSync(join(skillDir(scope), "SKILL.md"), "utf8"))).toEqual(["say-hi"]);
  });

  test("the next turn offers the tool and lists the skill; deleting both removes both", async () => {
    await pair();
    expect(await offered()).toContain("script___say-hi");
    expect(kernel.root.skills.has("greeter")).toBe(true);
    await call("skill_write", { op: "delete", name: "greeter" });
    await call("tool_write", { op: "delete", name: "say-hi" });
    expect(await offered()).not.toContain("script___say-hi");
    expect(kernel.root.skills.has("greeter")).toBe(false);
  });
});

describe("all or nothing", () => {
  test("a skill half that fails removes the tool again and revokes its trust", async () => {
    mkdirSync(skillDir("user"), { recursive: true }); // a folder the writer refuses to replace, though no skill is registered there
    await expect(pair()).rejects.toThrow("the tool was removed again");
    expect(existsSync(toolDir("user"))).toBe(false);
    expect(existsSync(join(skillDir("user"), "SKILL.md"))).toBe(false);
  });

  test.each([
    ["a bad tool half", { op: "create", name: "say-hi", manifest: { description: "x" }, source: "echo\n", skill: SKILL }],
    ["a reserved tool name", { op: "create", name: "tool-write", manifest, source: "echo\n", skill: SKILL }],
    ["a bad skill name", { op: "create", name: "say-hi", manifest, source: "echo\n", skill: { ...SKILL, name: "Bad Name" } }],
  ])("%s writes nothing", async (_label, input) => {
    await expect(call("tool_write", input)).rejects.toThrow();
    expect(existsSync(toolDir("user", String(input.name)))).toBe(false);
    expect(existsSync(skillDir("user"))).toBe(false);
  });

  test("an existing skill name is refused before the tool is written", async () => {
    await call("skill_write", SKILL);
    await expect(pair()).rejects.toThrow("already exists");
    expect(existsSync(toolDir("user"))).toBe(false);
  });
});

describe("the link", () => {
  test("a plain manifest.skill must name an existing skill", async () => {
    await expect(call("tool_write", { op: "create", name: "say-hi", manifest: { ...manifest, skill: "ghost" }, source: "echo\n" })).rejects.toThrow("no such skill");
    await call("skill_write", SKILL);
    await call("tool_write", { op: "create", name: "say-hi", manifest: { ...manifest, skill: "greeter" }, source: "echo\n" });
    expect(toolJson("user").skill).toBe("greeter");
  });

  test("update keeps the link when the model leaves skill out", async () => {
    await pair();
    await call("tool_write", { op: "update", name: "say-hi", manifest, source: "echo again\n" });
    expect(toolJson("user")).toMatchObject({ skill: "greeter", version: 2 });
  });

  test("delete tool: the skill list loses it, a warning names the skill, the skill stays", async () => {
    await pair();
    const result = JSON.parse(await call("tool_write", { op: "delete", name: "say-hi" }));
    expect(result.warnings[0]).toContain("greeter");
    expect(skillToolsOf(readFileSync(join(skillDir("user"), "SKILL.md"), "utf8"))).toEqual([]);
    expect(kernel.root.skills.has("greeter")).toBe(true);
  });

  test("delete skill: the tool stays, its link is cleared and its version goes up", async () => {
    await pair();
    await call("skill_write", { op: "delete", name: "greeter" });
    expect(existsSync(skillDir("user"))).toBe(false);
    expect(toolJson("user")).toEqual(expect.objectContaining({ version: 2 }));
    expect(toolJson("user").skill).toBeUndefined();
    expect(userVerdict()).toBe(TrustVerdict.trusted);
  });
});

describe("the list of the script tools", () => {
  test("lists both scopes (the user scope alone without a project), and each tool names its skill and state", async () => {
    await pair("user", SKILL, "say-hi");
    await call("tool_write", { op: "create", name: "shared", scope: "project", manifest: { ...manifest, description: "Project one" }, source: "echo project\n" });
    await call("tool_write", { op: "disable", name: "say-hi", scope: "user" });
    const rows = listedToolsOf({ ...userRoots(), projectRoot: project });
    expect(rows.map((row) => [row.name, row.scope, row.skill, row.state])).toEqual([
      ["say-hi", "user", "greeter", "disabled"],
      ["shared", "project", null, "active"],
    ]);
    expect(rows[1]).toMatchObject({ description: "Project one", access: "read" });
    expect(listedToolsOf(userRoots()).map((row) => [row.name, row.scope])).toEqual([["say-hi", "user"]]);
  });
});
