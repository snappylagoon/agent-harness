import "@agent-harness/host/PluginBindings";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { aiToolListEverything } from "@agent-harness/agent";
import { pluginTurnTools } from "@agent-harness/host/PluginTurnTools";
import { bootHarness, PluginCapability, PluginTrust } from "@agent-harness/kernel";
import type { IBrowserAutomationPort, IKernel } from "@agent-harness/kernel";
import { browserToolAccess, browserToolDescriptions } from "@agent-harness/plugin-browser-tools";


const MODULE = "@agent-harness/plugin-browser-tools/Tools";
const NAMES = Object.keys(browserToolDescriptions);
const SESSION = { id: "00000000-0000-0000-0000-000000000001" };
const port: IBrowserAutomationPort = { begin: () => ({ unavailable: true }), checkSecrets: () => undefined, redact: (text) => text };

let kernel: IKernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const rowPath = (file: string): string => file === "plugins.desktop.yaml"
  ? join(import.meta.dir, "../../apps/agent-harness-api/resources/plugins.desktop.yaml")
  : join(import.meta.dir, "../../config", file);
const rowOf = (file: string): { id: string; module: string } => {
  const rows = (Bun.YAML.parse(readFileSync(rowPath(file), "utf8")) as { plugins: { id: string; module: string }[] }).plugins;
  return rows.find((row) => row.id === "browser-tools")!;
};
const mount = async (file: string): Promise<IKernel> => {
  kernel = await bootHarness({ plugins: [rowOf(file)] as never });
  (kernel.root as unknown as { provide(key: string, value: unknown): void }).provide("browserAutomation", port);
  return kernel;
};

describe.each(["plugins.yaml", "plugins.desktop.yaml", "plugins.consumer.yaml"])("the row of config/%s", (file) => {
  test("is the package specifier, so the plugin is bundled", () => {
    expect(rowOf(file).module).toBe(MODULE);
  });

  test("mounts bundled with turn_tools and browser_automation, and registers one entry whose list equals the descriptions", async () => {
    const mounted = await mount(file);
    const row = mounted.snapshot().plugins.find((plugin) => plugin.id === "browser-tools")!;
    expect(row.status).toBe("active");
    expect(row.trust).toBe(PluginTrust.Bundled);
    expect([...row.capabilities].sort()).toEqual([PluginCapability.BrowserAutomation, PluginCapability.TurnTools].sort());
    const entries = mounted.root.turnTools.list();
    expect(entries.map(({ id }) => id)).toEqual(["plugin:browser-tools:browser"]);
    expect(await entries[0]!.entry.list!({ sessionId: SESSION.id })).toEqual(NAMES.map((name) => ({ name, description: browserToolDescriptions[name as keyof typeof browserToolDescriptions], access: browserToolAccess(name) })));
  });
});

describe("the turn union", () => {
  test.each([
    ["the core copy serves the names", new Set(NAMES), []],
    ["no core copy serves them", new Set<string>(), NAMES],
  ] as const)("when %s the plugin offers %j", async (_name, reserved, expected) => {
    const mounted = await mount("plugins.desktop.yaml");
    const plugged = await pluginTurnTools(mounted, SESSION, { turnId: "t1", reserved });
    const offered = plugged.runtime === undefined ? [] : (await plugged.runtime.tools(aiToolListEverything())).map((spec) => spec.tool.name);
    expect(offered.sort()).toEqual([...expected].sort());
    await plugged.runtime?.aclose?.();
  });
});
