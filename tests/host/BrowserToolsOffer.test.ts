import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools";
import { AiCallerSchema, AiErrorCode, BROWSER_TOOL_NAMES } from "@agent-harness/core";
import { consumerRows } from "@agent-harness/api/ConsumerPlugins";
import { PluginCapability, bootHarness } from "@agent-harness/kernel";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";

import { pluginTurnTools } from "../../packages/host/src/PluginTurnTools";
import { quietChat } from "./QuietChat";

// The offer table of the browser tools after the flip (docs/specs/2026-12-18-migrate-browser-tools-plan.md): the host no longer offers them itself;
// the `browser-tools` plugin does, through the `turnTools` registry. The same agents see the same eight tools; the plugin rows follow.

setDefaultTimeout(60_000);
const ann = AiCallerSchema.parse({ id: "ann" });
const ROOT = join(import.meta.dir, "../..");
const dirs: string[] = [];
const scratch = (): string => { const dir = mkdtempSync(join(tmpdir(), "host-bt-offer-")); dirs.push(dir); return dir; };
afterAll(() => { for (const dir of dirs.splice(0)) try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* held */ } });

const EIGHT = [...BROWSER_TOOL_NAMES] as string[];
const agentYaml = (name: string, body: string): string => `version: 1\nagent: ${name}\ndescription: ${name}\ninstructions: |\n  Work.\n${body}`;

describe("who is offered the browser tools (a real host)", () => {
  let host: IHost;
  beforeAll(async () => {
    const dir = scratch(), agents = join(dir, "agents");
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, "narrow-skill.agent.yaml"), agentYaml("narrow-skill", "tools:\n  enabled: [bash]\n  access: read\nskills: [browser-requests]\n"));
    writeFileSync(join(agents, "with-mcp.agent.yaml"), agentYaml("with-mcp", "mcp: []\n"));
    const rows = consumerRows(dir).filter((row) => row["id"] !== "fake" && row["id"] !== "agents-directory");
    host = await createHost({
      plugins: [...rows, { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["ok"], cycle: true } }, { id: "skills-internal", module: "@agent-harness/plugin-skills/Internal" }, { id: "agents-directory", module: "@agent-harness/plugin-agents/Directory", options: { shipped: true, user: agents } }] as never,
      projects: join(dir, "projects"),
      workspaceFolders: join(dir, "state", "workspace-folders.json"),
      agent: { model: "fake:scripted", settings: { budget: { maxSteps: 4, maxSeconds: 20 } } } as never,
      embedding: "none",
      loops: { embedding: false, files: false, recovery: false, turns: false } as never,
    });
    await quietChat(host);
  });
  afterAll(async () => { await host?.dispose(); });

  /** The tool names the model was sent for one turn of the session. */
  async function offered(sessionId: string): Promise<string[]> {
    const binding = (host.kernel.root.providers.get("fake") as unknown as { factory(): { requests: { tools?: { name?: string; function?: { name: string } }[] }[] } }).factory();
    const before = binding.requests.length;
    const out = await host.startTurn({ caller: ann, sessionId, message: "go" });
    const stop = Date.now() + 20_000;
    for (;;) {
      const got = await host.getTurn({ caller: ann, sessionId, turnId: out.turn!.id });
      if (!["pending", "running"].includes(got.turn.state)) break;
      if (Date.now() > stop) throw new Error("STALE: the turn did not end");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return (binding.requests.slice(before).at(-1)!.tools ?? []).map((tool) => tool.function?.name ?? tool.name ?? "");
  }
  const browserOf = (names: string[]): string[] => names.filter((name) => EIGHT.includes(name)).sort();

  // (a) the visible set per agent. Rows: [what it is, the agent (undefined: none bound), the browser tools it sees]. The mcp row differs from the core offer, which filtered by the registry ids of an mcp agent (the report of bt3 says so).
  test.each([
    ["an unbound host agent", undefined, [...EIGHT].sort()],
    ["a bound agent with a narrow list and the skill", "narrow-skill", [...EIGHT].sort()],
    ["web-researcher (no list)", "web-researcher", [...EIGHT].sort()],
    ["a bound agent with mcp", "with-mcp", [...EIGHT].sort()],
  ] as const)("%s sees the browser tools %j", async (_name, agent, expected) => {
    const { session } = await host.createSession({ caller: ann, ...(agent === undefined ? {} : { agent }) });
    expect(browserOf(await offered(session.id))).toEqual([...expected]);
  });

  test("(e) the owner of a browser tool is the plugin; none of the core sources offers the name twice", async () => {
    const { session } = await host.createSession({ caller: ann, agent: "web-researcher" });
    const names = await offered(session.id);
    expect(host.toolOwner(session.id, "browser_open")).toBe("browser-tools");
    expect(names.filter((name) => name === "browser_open")).toHaveLength(1);
  });
});

// The plugin rows, on a kernel with the plugin and a stub of the port (the port itself has its own tests).
const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
const g = globalThis as Record<string, unknown>;
const session = { id: "s1" };
const PLUGIN = { id: "browser-tools", module: "@agent-harness/plugin-browser-tools/Tools" };
const stubPort = (unavailable: boolean) => ({ begin: () => (unavailable ? { unavailable: true as const } : (() => { throw new Error("not reached"); })()), redact: (text: string) => text, checkSecrets: () => undefined });
const names = async (runtime: { tools(enabled: never): Promise<{ tool: { name: string } }[]> } | undefined): Promise<string[]> =>
  runtime === undefined ? [] : (await runtime.tools(aiToolListEverything() as never)).map((spec) => spec.tool.name).sort();
const callOf = (tool: string) => AiToolInvocationSchema.parse({ callId: `c_${tool}`, tool, input: { url: "https://example.com/" }, enabled: aiToolListEverything(), caller: ann, conversationId: session.id.replaceAll("-", "") });
async function kernelWith(rows: object[], allow?: Record<string, string[]>) {
  const dir = scratch();
  const kernel = await bootHarness({ plugins: rows as never, baseUrl, reload: { cacheDir: dir }, ...(allow === undefined ? {} : { allow }) });
  (kernel.root as unknown as { provide(key: string, value: unknown): void }).provide("browserAutomation", stubPort(true));
  return kernel;
}

describe("the browser-tools plugin in a kernel", () => {
  test("(b) a narrow tools.enabled offers only the named tools and a hidden call is refused as unknown", async () => {
    const kernel = await kernelWith([PLUGIN]);
    const plugged = await pluginTurnTools(kernel, session, { toolsEnabled: ["browser_open"] });
    expect(await names(plugged.runtime)).toEqual(["browser_open"]);
    const refused = await plugged.runtime?.invoke(callOf("browser_snapshot"));
    expect(refused?.kind).toBe("failed");
    expect(JSON.stringify(refused)).toContain(AiErrorCode.UnknownTool);
    await plugged.runtime?.aclose?.();
    await kernel.dispose();
  });

  test("(c) no controller: the eight tools are listed and a call is refused naming the controller", async () => {
    const kernel = await kernelWith([PLUGIN]);
    const plugged = await pluginTurnTools(kernel, session);
    expect(await names(plugged.runtime)).toEqual([...EIGHT].sort());
    const refused = await plugged.runtime?.invoke(callOf("browser_open"));
    expect(refused?.kind).toBe("failed");
    expect(JSON.stringify(refused)).toMatch(/controller/i);
    await plugged.runtime?.aclose?.();
    await kernel.dispose();
  });

  test("(d) a second plugin that offers browser_open does not shadow it; the owner stays browser-tools", async () => {
    g["ttConfig"] = { other: { names: ["browser_open", "extra"] } };
    const kernel = await kernelWith([PLUGIN, { id: "other", module: "./fixtures/TurnToolsRecorder.ts" }], { other: [PluginCapability.TurnTools] });
    const plugged = await pluginTurnTools(kernel, session);
    expect(await names(plugged.runtime)).toEqual([...EIGHT, "extra"].sort());
    expect(plugged.owners.get("browser_open")).toBe("browser-tools");
    expect(plugged.owners.get("extra")).toBe("other");
    await plugged.runtime?.aclose?.();
    await kernel.dispose();
  });

  test("(f) after a revoke (the plugin unmounted) the live runtime refuses with capability_denied and the next turn offers nothing", async () => {
    const kernel = await kernelWith([PLUGIN]);
    const plugged = await pluginTurnTools(kernel, session);
    await names(plugged.runtime);
    await kernel.unmount("browser-tools");
    const denied = await plugged.runtime?.invoke(callOf("browser_open"));
    expect(denied?.kind).toBe("failed");
    expect(JSON.stringify(denied)).toContain(AiErrorCode.CapabilityDenied);
    await plugged.runtime?.aclose?.();
    expect((await pluginTurnTools(kernel, session)).runtime).toBeUndefined();
    await kernel.dispose();
  });

  test("(g) the same module as a user plugin without turn_tools registers nothing", async () => {
    const kernel = await kernelWith([{ id: "bt", module: join(ROOT, "packages/plugin-browser-tools/src/Tools.ts") }], { bt: [] });
    expect(kernel.root.turnTools.list()).toEqual([]);
    expect((await pluginTurnTools(kernel, session)).runtime).toBeUndefined();
    await kernel.dispose();
  });
});
