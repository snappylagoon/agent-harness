import { goldenLabel } from "../support/Titles";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { MCP_INSTALL_TOOL } from "@agent-harness/plugin-mcp/Install";
import { SKILL_CREATE_TOOL } from "@agent-harness/plugin-skills/Authored";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ScriptedGenerator, answer } from "../../agent/EngineSupport";
import { PLUGIN_EVENTS, collectPluginEvents } from "../support/PluginEvents";

// G30 (offline): the MCP and skills seams hold together, seen through the plugin events the journal does not carry: `mcp_install` on a real stdio server,
// `skill_create` live without a restart, and the marketplace install flow. The behaviour of each is held by tests/mcp/Install.test.ts,
// tests/seams/SkillAuthored.test.ts and tests/host/Marketplace.test.ts; this one holds that none of them warns, refuses or breaks a bundle.

const STDIO_SCRIPT = resolve("tests/mcp/fixtures/StdioServer.ts");
const kernels: IKernel[] = [];
const hosts: IHost[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a temp file the OS still holds (the libSQL file on Windows)
    }
  }
});

const temp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
const put = (root: string, path: string, content: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};

async function until(check: () => boolean | Promise<boolean>, step: string, ms = 10_000): Promise<void> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  console.error(`STALE: ${step}`);
  throw new Error(`STALE: ${step}`);
}

describe(`${goldenLabel("G30")}: the MCP and skills seams`, () => {
  test("mcp_install and skill_create: a server connects, a skill is listed at once, and nothing warns or refuses", async () => {
    const dir = temp("golden-seams-");
    const skills = join(dir, "skills");
    mkdirSync(skills);
    const kernel = await bootHarness({
      plugins: [
        { id: "mcp", module: "@agent-harness/plugin-mcp/Servers", options: { stateDir: join(dir, "mcp") } },
        { id: "authored", module: "@agent-harness/plugin-skills/Authored", options: { directory: skills } },
      ] as never,
    });
    kernels.push(kernel);
    const events = collectPluginEvents(kernel.root as never);
    const call = async (tool: string, input: Record<string, unknown>): Promise<unknown> => await kernel.root.tools.get(tool)!.handler(input, {} as never);

    await call(MCP_INSTALL_TOOL, { id: "fx", command: process.execPath, args: [STDIO_SCRIPT] });
    await until(() => events.count(PLUGIN_EVENTS.McpChanged) > 0, "mcp/changed after the install");
    expect(kernel.root.tools.has("fx___echo")).toBe(true);

    await call(SKILL_CREATE_TOOL, { name: "release-notes", description: "Writes release notes.", when_to_use: "Release notes are asked for.", body: "Group the git log by type." });
    expect(kernel.root.skills.get("release-notes")?.render()).toContain("Group the git log by type.");

    expect(events.count(PLUGIN_EVENTS.McpWarned)).toBe(0);
    expect(events.count(PLUGIN_EVENTS.SkillsRefused)).toBe(0);
    expect(events.count(PLUGIN_EVENTS.SkillsWarned)).toBe(0);
  }, 30_000);

  test("the marketplace install flow lists the plugin's skill and refuses no bundle", async () => {
    const market = temp("golden-market-");
    put(market, "plugins/tools/.claude-plugin/plugin.json", JSON.stringify({ name: "tools", version: "1.0.0" }));
    put(market, "plugins/tools/skills/lint/SKILL.md", "---\ndescription: Lint it\n---\nLint.");
    put(market, ".claude-plugin/marketplace.json", JSON.stringify({ name: "team", plugins: [{ name: "tools", source: "./plugins/tools" }] }));
    const dir = temp("golden-host-");
    const state = join(dir, "plugins");
    const host = await createHost({
      plugins: [
        { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
        { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
        { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
        { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
        { id: "marketplace", module: "@agent-harness/plugin-marketplace/Marketplace", options: { stateDir: state } },
        { id: "bundles", module: "@agent-harness/plugin-marketplace/Bundles", options: { stateDir: state } },
      ] as never,
      agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: new ScriptedGenerator(answer("done")), commit })),
      polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
      loops: { recovery: false },
    });
    hosts.push(host);
    const events = collectPluginEvents(host.kernel.root as never);
    host.marketplaceAdd({ kind: "marketplace", ref: market });
    host.marketplaceAdd({ kind: "plugin", ref: "tools@team", trusted: true });
    await until(async () => (await host.listSkills({ caller: { id: "ann" } as never })).items.some((skill) => skill.name === "tools:lint"), "the installed skill is listed");
    expect(events.count(PLUGIN_EVENTS.BundlesRefused)).toBe(0);
    expect(events.count(PLUGIN_EVENTS.SkillsRefused)).toBe(0);
  }, 30_000);
});
