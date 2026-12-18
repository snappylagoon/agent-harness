import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { aiToolListEverything } from "@agent-harness/agent";
import { SCRIPT_TOOL_PREFIX } from "@agent-harness/core";
import { PluginCapability, bootHarness } from "@agent-harness/kernel";
import { buildScriptTurnTools } from "@agent-harness/plugin-script-tools/Exposure";
import { ToolScope, listTools, toolsDirOf } from "@agent-harness/plugin-script-tools/Scopes";
import type { IToolRoots } from "@agent-harness/plugin-script-tools/Scopes";
import { createTool } from "@agent-harness/plugin-script-tools/Store";
import type { IToolInput } from "@agent-harness/plugin-script-tools/Store";
import { setDisabled } from "@agent-harness/plugin-script-tools/State";
import { ToolTrust } from "@agent-harness/plugin-script-tools/Trust";
import { scriptTurnToolsFactory, scriptTurnToolsList } from "@agent-harness/plugin-script-tools/TurnToolsEntry";

import { pluginTurnTools } from "../../packages/host/src/PluginTurnTools";

// `script-tools` offers `script___<name>` through registerTurnTools (capability turn_tools), only while its gate hook is registered.

const dir = mkdtempSync(join(tmpdir(), "script-turn-tools-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const roots: IToolRoots = { userDir: join(dir, "tools"), projectRoot: join(dir, "project") };
const deps = { dataDir: join(dir, "runs"), trust: new ToolTrust(join(dir, "trust.json")) };
const input = (name: string, access: "read" | "write" = "read"): IToolInput => ({
  fields: { name, description: `does ${name}`, interpreter: "bash", entry: "run.sh", args_schema: { type: "object", properties: { x: { type: "string" } } }, permissions: { access, network: false }, created_by: "model" },
  entryText: "echo hi\n",
});
const long = "a".repeat(56);
createTool(ToolScope.user, roots, input("from-user"));
createTool(ToolScope.user, roots, input("writer", "write"));
createTool(ToolScope.project, roots, input("from-project"));
createTool(ToolScope.user, roots, input("off"));
createTool(ToolScope.user, roots, input(long));
setDisabled(join(toolsDirOf(ToolScope.user, roots), "off"), true);

const specs = async (runtime: { tools(enabled: never): Promise<readonly unknown[]> } | undefined): Promise<unknown[]> => (runtime === undefined ? [] : [...(await runtime.tools(aiToolListEverything() as never))]);
const factory = (gateRegistered: () => boolean) => scriptTurnToolsFactory({ deps, rootsOf: () => roots, sessionFolder: () => null, gateRegistered });
const session = { id: "00000000-1111" };

describe("the script turn tools factory", () => {
  test("serves the same tools as buildScriptTurnTools (user, project, access)", async () => {
    const direct = await specs(buildScriptTurnTools(listTools(roots), deps, { projectRoot: roots.projectRoot, cwd: null }));
    const served = await specs((await factory(() => true)(session, undefined as never, undefined as never))?.tools);
    expect(served).toEqual(direct);
    expect(direct.length).toBe(3);
  });

  test.each([
    ["a user tool", "from-user", true],
    ["a project tool", "from-project", true],
    ["a disabled tool", "off", false],
    ["a name over 55 characters", long, false],
  ] as const)("%s: offered is %p", async (_label, name, offered) => {
    const served = (await specs((await factory(() => true)(session, undefined as never, undefined as never))?.tools)) as { tool: { name: string } }[];
    expect(served.some((spec) => spec.tool.name === `${SCRIPT_TOOL_PREFIX}${name}`)).toBe(offered);
  });

  test("no gate registered: no tools; a throwing read: no tools", () => {
    expect(factory(() => false)(session, undefined as never, undefined as never)).toBeUndefined();
    const broken = scriptTurnToolsFactory({ deps, rootsOf: () => { throw new Error("boom"); }, sessionFolder: () => null, gateRegistered: () => true });
    expect(broken(session, undefined as never, undefined as never)).toBeUndefined();
  });
});

describe("through the host", () => {
  const GRANT = [PluginCapability.ContributeTools, PluginCapability.HooksGate, PluginCapability.TurnTools];
  const boot = (allow: Record<string, string[]>) =>
    bootHarness({
      plugins: [{ id: "script-tools", module: "@agent-harness/plugin-script-tools/Tools", options: { userDir: roots.userDir, trustFile: join(dir, "trust.json"), dataDir: join(dir, "runs") } }] as never,
      baseUrl: import.meta.url,
      reload: { cacheDir: dir },
      allow,
    });
  const served = async (kernel: Awaited<ReturnType<typeof boot>>, toolsEnabled: readonly string[] | null): Promise<string[]> => {
    const plugged = await pluginTurnTools(kernel, session, { toolsEnabled });
    const names = ((await specs(plugged.runtime)) as { tool: { name: string } }[]).map((spec) => spec.tool.name);
    await plugged.runtime?.aclose?.();
    return names;
  };

  test("a narrow tools.enabled hides them, null serves them all", async () => {
    const kernel = await boot({ "script-tools": GRANT });
    expect(await served(kernel, ["bash"])).toEqual([]);
    expect((await served(kernel, null)).every((name) => name.startsWith(SCRIPT_TOOL_PREFIX))).toBe(true);
    expect((await served(kernel, null)).length).toBe(2); // the two user tools: this session has no project
    await kernel.dispose();
  }, 60_000);
});

describe("the script turn tools list", () => {
  // two project folders: both have "shared" (the first keeps it), "only-b" is in the second, "a-user" is a (disabled) user tool; the store refuses a project tool named like a user tool, so the shadowing rule is the merge of the two scopes of one name
  const projectA = join(dir, "pa");
  const projectB = join(dir, "pb");
  const userDir = join(dir, "tools-list");
  const at = (projectRoot: string | null): IToolRoots => ({ userDir, projectRoot });
  const named = (name: string, description: string): IToolInput => ({ ...input(name), fields: { ...input(name).fields, description } });
  createTool(ToolScope.user, at(null), named("a-user", "user a"));
  createTool(ToolScope.project, at(projectA), named("shared", "project a"));
  createTool(ToolScope.project, at(projectB), named("shared", "project b"));
  createTool(ToolScope.project, at(projectB), named("only-b", "project b only"));
  setDisabled(join(toolsDirOf(ToolScope.user, at(null)), "a-user"), true);
  const list = scriptTurnToolsList({ rootsOf: (id) => at(id === "s1" ? projectB : null) });
  const shown = (rows: readonly { name: string; scope?: string; description: string; state?: string }[]) => rows.map((row) => [row.name, row.scope, row.description]);

  test.each([
    ["projectRoots: the user scope and every project, the earlier project keeps a name", { projectRoots: [projectA, projectB] }, [
      [`${SCRIPT_TOOL_PREFIX}a-user`, "user", "user a"], [`${SCRIPT_TOOL_PREFIX}only-b`, "project", "project b only"], [`${SCRIPT_TOOL_PREFIX}shared`, "project", "project a"],
    ]],
    ["no project roots: the user scope", { projectRoots: [] }, [[`${SCRIPT_TOOL_PREFIX}a-user`, "user", "user a"]]],
    ["a session: the user scope and its project", { sessionId: "s-1" }, [[`${SCRIPT_TOOL_PREFIX}a-user`, "user", "user a"], [`${SCRIPT_TOOL_PREFIX}only-b`, "project", "project b only"], [`${SCRIPT_TOOL_PREFIX}shared`, "project", "project b"]]],
  ] as const)("%s", (_label, query, expected) => {
    expect(shown(list(query as never))).toEqual(expected);
  });

  test("a disabled tool is listed with its state; a failing read lists nothing", () => {
    expect(list({ projectRoot: null }).find((row) => row.name === `${SCRIPT_TOOL_PREFIX}a-user`)?.state).toBe("disabled");
    expect(scriptTurnToolsList({ rootsOf: () => { throw new Error("boom"); } })({ projectRoot: null })).toEqual([]);
  });
});
