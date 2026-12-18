import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { aiToolListEverything } from "@agent-harness/agent";
import { pluginTurnTools } from "@agent-harness/host/PluginTurnTools";
import { bootHarness, PluginCapability, PluginTrust } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { COMPUTER_CAPABILITIES, ComputerPlugin, computerToolAccess, computerToolDescriptions } from "@agent-harness/plugin-computer-tools";

import { FakeComputerEngine, fakeComputerPort } from "../fixtures/computer-fake/Engine";

// `computer-tools` (c2): the plugin mounts bundled with both capabilities, registers one entry and lists the described tools. The row is off in the shipped configs.

const MODULE = "@agent-harness/plugin-computer-tools/Tools";
const NAMES = Object.keys(computerToolDescriptions);
const SESSION = { id: "00000000-0000-0000-0000-000000000001" };

let kernel: IKernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const rowOf = (file: string): { id: string; module: string; enabled?: boolean } => {
  const rows = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "../../config", file), "utf8")) as { plugins: { id: string; module: string; enabled?: boolean }[] }).plugins;
  return rows.find((row) => row.id === ComputerPlugin.Name)!;
};
// The shipped row is off; the test turns it on to mount the module the row names.
const mount = async (file: string): Promise<IKernel> => {
  const { enabled: _off, ...row } = rowOf(file);
  kernel = await bootHarness({ plugins: [row] as never });
  (kernel.root as unknown as { provide(key: string, value: unknown): void }).provide("computerAutomation", fakeComputerPort(new FakeComputerEngine()));
  return kernel;
};

describe.each(["plugins.yaml", "plugins.desktop.yaml"])("the row of config/%s", (file) => {
  test("is the package specifier and is off by default", () => {
    expect(rowOf(file).module).toBe(MODULE);
    expect(rowOf(file).enabled).toBe(false);
  });

  test("mounts bundled with exactly turn_tools and computer_automation, one entry whose list equals the descriptions", async () => {
    const mounted = await mount(file);
    const row = mounted.snapshot().plugins.find((plugin) => plugin.id === ComputerPlugin.Name)!;
    expect(row.status).toBe("active");
    expect(row.trust).toBe(PluginTrust.Bundled);
    expect([...row.capabilities].sort()).toEqual([PluginCapability.ComputerAutomation, PluginCapability.TurnTools].sort());
    expect([...row.capabilities].sort()).toEqual([...COMPUTER_CAPABILITIES].sort());
    const entries = mounted.root.turnTools.list();
    expect(entries.map(({ id }) => id)).toEqual([`plugin:${ComputerPlugin.Name}:${ComputerPlugin.TurnTools}`]);
    expect(await entries[0]!.entry.list!({ sessionId: SESSION.id })).toEqual(NAMES.map((name) => ({ name, description: computerToolDescriptions[name as keyof typeof computerToolDescriptions], access: computerToolAccess(name) })));
  });
});

test("the consumer config does not carry the row", () => {
  const rows = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "../../config/plugins.consumer.yaml"), "utf8")) as { plugins?: { id: string }[] }).plugins ?? [];
  expect(rows.some((row) => row.id === ComputerPlugin.Name)).toBe(false);
});

describe("the list query", () => {
  test.each([
    ["a session", { sessionId: SESSION.id }],
    ["a project root", { projectRoot: "/p" }],
    ["no project", { projectRoot: null }],
    ["project roots", { projectRoots: ["/p", "/q"] }],
  ] as const)("%s gives the same rows", async (_name, query) => {
    const mounted = await mount("plugins.desktop.yaml");
    expect((await mounted.root.turnTools.list()[0]!.entry.list!(query)).map((row) => row.name)).toEqual(NAMES);
  });
});

describe("the turn union", () => {
  test("the plugin offers the described tools", async () => {
    const mounted = await mount("plugins.desktop.yaml");
    const plugged = await pluginTurnTools(mounted, SESSION, { turnId: "t1", reserved: new Set<string>() });
    const offered = plugged.runtime === undefined ? [] : (await plugged.runtime.tools(aiToolListEverything())).map((spec) => spec.tool.name);
    expect(offered.sort()).toEqual([...NAMES].sort());
    await plugged.runtime?.aclose?.();
  });
});
