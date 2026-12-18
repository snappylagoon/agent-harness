import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools";
import { AiCallerSchema, AiErrorCode } from "@agent-harness/core";
import { PluginCapability, bootHarness } from "@agent-harness/kernel";
import { computerToolDescriptions } from "@agent-harness/plugin-computer-tools";

import { pluginTurnTools } from "../../packages/host/src/PluginTurnTools";
import { FakeComputerEngine, fakeComputerPort } from "../fixtures/computer-fake/Engine";

// The offer table of the computer tools: the `computer-tools` plugin offers them through the `turnTools` registry, on a kernel with a port
// (the fake engine, or a stub that is unavailable). The port itself has its own tests (ComputerPort.test.ts).

setDefaultTimeout(60_000);
const ann = AiCallerSchema.parse({ id: "ann" });
const ROOT = join(import.meta.dir, "../..");
const dirs: string[] = [];
const scratch = (): string => { const dir = mkdtempSync(join(tmpdir(), "host-ct-offer-")); dirs.push(dir); return dir; };
afterAll(() => { for (const dir of dirs.splice(0)) try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* held */ } });

const NAMES = Object.keys(computerToolDescriptions);
const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
const g = globalThis as Record<string, unknown>;
const session = { id: "s1" };
const PLUGIN = { id: "computer-tools", module: "@agent-harness/plugin-computer-tools/Tools" };
const names = async (runtime: { tools(enabled: never): Promise<{ tool: { name: string } }[]> } | undefined): Promise<string[]> =>
  runtime === undefined ? [] : (await runtime.tools(aiToolListEverything() as never)).map((spec) => spec.tool.name).sort();
const callOf = (tool: string, input: Record<string, unknown> = {}) => AiToolInvocationSchema.parse({ callId: `c_${tool}`, tool, input, enabled: aiToolListEverything(), caller: ann, conversationId: session.id.replaceAll("-", "") });
async function kernelWith(rows: object[], port: unknown = fakeComputerPort(new FakeComputerEngine(), "no_controller"), allow?: Record<string, string[]>) {
  const kernel = await bootHarness({ plugins: rows as never, baseUrl, reload: { cacheDir: scratch() }, ...(allow === undefined ? {} : { allow }) });
  if (port !== null) (kernel.root as unknown as { provide(key: string, value: unknown): void }).provide("computerAutomation", port);
  return kernel;
}

describe("the computer-tools plugin in a kernel", () => {
  test("(a) with no tools.enabled list (an unbound agent) it offers every described tool", async () => {
    const kernel = await kernelWith([PLUGIN]);
    const plugged = await pluginTurnTools(kernel, session);
    expect(await names(plugged.runtime)).toEqual([...NAMES].sort());
    await plugged.runtime?.aclose?.();
    await kernel.dispose();
  });

  test("(b) a narrow tools.enabled offers only the named tools and a hidden call is refused as unknown", async () => {
    const kernel = await kernelWith([PLUGIN]);
    const plugged = await pluginTurnTools(kernel, session, { toolsEnabled: ["computer_apps"] });
    expect(await names(plugged.runtime)).toEqual(["computer_apps"]);
    const refused = await plugged.runtime?.invoke(callOf("computer_snapshot", { target_id: "t1", expected_target_epoch: 1 }));
    expect(refused?.kind).toBe("failed");
    expect(JSON.stringify(refused)).toContain(AiErrorCode.UnknownTool);
    await plugged.runtime?.aclose?.();
    await kernel.dispose();
  });

  test.each(["os", "no_turn", "no_controller", "elevated_host"] as const)("(c) port unavailable (%s): the tools are listed and a call is refused naming the reason", async (reason) => {
    const kernel = await kernelWith([PLUGIN], fakeComputerPort(new FakeComputerEngine(), reason));
    const plugged = await pluginTurnTools(kernel, session);
    expect(await names(plugged.runtime)).toEqual([...NAMES].sort());
    const refused = await plugged.runtime?.invoke(callOf("computer_apps"));
    expect(refused?.kind).toBe("failed");
    expect(JSON.stringify(refused)).toContain(reason);
    await plugged.runtime?.aclose?.();
    await kernel.dispose();
  });

  test("(c1) a refusal is not kept for the turn: the first begin is refused no_controller, the second call of computer_apps gets a generation", async () => {
    const port = fakeComputerPort(new FakeComputerEngine(), "no_controller", { refuseTimes: 1 });
    const kernel = await kernelWith([PLUGIN], port);
    const plugged = await pluginTurnTools(kernel, session);
    await names(plugged.runtime);
    const first = await plugged.runtime?.invoke(callOf("computer_apps"));
    expect(first?.kind).toBe("failed");
    expect(JSON.stringify(first)).toContain("the desktop app has not connected its computer controller yet");
    const second = await plugged.runtime?.invoke(callOf("computer_apps"));
    expect(JSON.stringify(second)).toContain("UNTRUSTED_SCREEN_CONTENT");
    expect(port.begins).toBe(2);
    await plugged.runtime?.aclose?.();
    await kernel.dispose();
  });

  test("(c3) no port at all: the plugin offers nothing", async () => {
    const kernel = await kernelWith([PLUGIN], null);
    expect((await pluginTurnTools(kernel, session)).runtime).toBeUndefined();
    await kernel.dispose();
  });

  test("(d) a call through the fake engine ends with a fenced view and cancels at cleanup", async () => {
    const port = fakeComputerPort(new FakeComputerEngine());
    const kernel = await kernelWith([PLUGIN], port);
    const plugged = await pluginTurnTools(kernel, session);
    await names(plugged.runtime);
    const done = await plugged.runtime?.invoke(callOf("computer_apps"));
    expect(JSON.stringify(done)).toContain("UNTRUSTED_SCREEN_CONTENT");
    expect(JSON.stringify(done)).not.toContain("process_id");
    await plugged.runtime?.aclose?.();
    expect(port.cancelled).toBe(1);
    await kernel.dispose();
  });

  test("(e) a second plugin that offers computer_apps does not shadow it; the owner stays computer-tools", async () => {
    g["ttConfig"] = { other: { names: ["computer_apps", "extra"] } };
    const kernel = await kernelWith([PLUGIN, { id: "other", module: "./fixtures/TurnToolsRecorder.ts" }], undefined, { other: [PluginCapability.TurnTools] });
    const plugged = await pluginTurnTools(kernel, session);
    expect(await names(plugged.runtime)).toEqual([...NAMES, "extra"].sort());
    expect(plugged.owners.get("computer_apps")).toBe("computer-tools");
    expect(plugged.owners.get("extra")).toBe("other");
    await plugged.runtime?.aclose?.();
    await kernel.dispose();
  });

  test("(f) after a revoke (the plugin unmounted) the live runtime refuses with capability_denied and the next turn offers nothing", async () => {
    const kernel = await kernelWith([PLUGIN]);
    const plugged = await pluginTurnTools(kernel, session);
    await names(plugged.runtime);
    await kernel.unmount("computer-tools");
    const denied = await plugged.runtime?.invoke(callOf("computer_apps"));
    expect(denied?.kind).toBe("failed");
    expect(JSON.stringify(denied)).toContain(AiErrorCode.CapabilityDenied);
    await plugged.runtime?.aclose?.();
    expect((await pluginTurnTools(kernel, session)).runtime).toBeUndefined();
    await kernel.dispose();
  });

  test("(g) the same module as a user plugin without turn_tools registers nothing", async () => {
    const kernel = await kernelWith([{ id: "ct", module: join(ROOT, "packages/plugin-computer-tools/src/Tools.ts") }], undefined, { ct: [] });
    expect(kernel.root.turnTools.list()).toEqual([]);
    expect((await pluginTurnTools(kernel, session)).runtime).toBeUndefined();
    await kernel.dispose();
  });

  test("(h) a factory over the time limit next to the plugin offers nothing; the computer tools stay", async () => {
    g["ttConfig"] = { slow: { names: ["slow_tool"], delayMs: 400 } };
    const kernel = await kernelWith([PLUGIN, { id: "slow", module: "./fixtures/TurnToolsRecorder.ts" }], undefined, { slow: [PluginCapability.TurnTools] });
    const plugged = await pluginTurnTools(kernel, session, { timeoutMs: 100 });
    expect(await names(plugged.runtime)).toEqual([...NAMES].sort());
    await plugged.runtime?.aclose?.();
    await kernel.dispose();
  });
});
