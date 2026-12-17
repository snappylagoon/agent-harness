import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { AiAgent, mcpMemory } from "@agent-harness/agent";
import { aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import { McpRuntime } from "@agent-harness/agent/tools/Mcp";
import { AiCallerSchema } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { runtimeToolEntry } from "@agent-harness/plugin-tools";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { quietChat } from "../host/QuietChat";
import { FILES } from "../support/FileTools";

// What an app shows when a person inspects a skill or a tool (`skills.get`, `tools.get`): the instructions of a skill, and the schemas of a tool, an MCP server's included.

const ann = AiCallerSchema.parse({ id: "ann" });
const STDIO_SCRIPT = resolve("tests/mcp/fixtures/StdioServer.ts");
const hosts: IHost[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds
    }
  }
});

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "mcp-inspect-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { root: dir, tools: [...FILES] } },
      { id: "mcp", module: "@agent-harness/plugin-mcp/Servers", options: { servers: { fx: { command: "bun", args: [STDIO_SCRIPT] } }, stateDir: join(dir, "mcp") } },
      { id: "skills", module: "@agent-harness/plugin-skills/Internal" },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: new ScriptedGenerator(answer("done")), commit })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
  } as never);
  hosts.push(host);
  await quietChat(host);
  void ann;
  return host;
}

async function connected(host: IHost): Promise<void> {
  const stop = Date.now() + 20_000;
  while (Date.now() < stop) {
    if (host.kernel.root.tools.has("fx___echo")) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("STALE: the MCP server did not connect");
}

describe("skills.get", () => {
  test("gives a skill's instructions and how it is called", async () => {
    const host = await open();
    const skill = await host.getSkill("agha-add-mcp", { caller: ann });
    expect(skill).toMatchObject({ name: "agha-add-mcp", loading: "on_demand", userInvocable: true, inputs: [] });
    expect(skill.description).toContain("MCP server");
    expect(skill.body).toContain("mcp_install");
    expect(skill.body.length).toBeGreaterThan(500);
  });

  test("a name that is not mounted is skill_not_found", async () => {
    const host = await open();
    await expect(host.getSkill("no-such-skill", { caller: ann })).rejects.toMatchObject({ code: "skill_not_found" });
  });
});

describe("tools.get", () => {
  test("gives a built-in tool's input schema, and no output schema (it returns text)", async () => {
    const host = await open();
    const tool = await host.getTool("file_read");
    expect(tool).toMatchObject({ name: "file_read", access: "read", server: null, outputSchema: null, workspace: null, groups: ["topic:files"] });
    expect(tool.inputSchema).toMatchObject({ type: "object", properties: { op: { type: "string" }, path: { type: "string" } }, required: ["op"] });
  });

  test("a tool of an MCP server names its server, and a write is a write", async () => {
    const host = await open();
    await connected(host);
    expect(await host.getTool("fx___echo")).toMatchObject({ server: "fx", inputSchema: { type: "object", properties: { text: { type: "string" } } } });
    expect(await host.getTool("fx___delete_all")).toMatchObject({ server: "fx", access: "write" });
    expect(await host.getTool("mcp_install")).toMatchObject({ server: null, access: "write" });
  });

  test("a name that is not mounted is tool_not_found", async () => {
    const host = await open();
    await expect(host.getTool("no_such_tool")).rejects.toMatchObject({ code: "tool_not_found" });
  });
});

describe("an MCP server's output schema", () => {
  test("is kept on the tool's spec and its registry entry, and a tool without one has none", async () => {
    const server = new McpServer({ name: "stats", version: "1.0.0" });
    server.registerTool(
      "count",
      { description: "Count words", inputSchema: { text: z.string() }, outputSchema: { words: z.number() }, annotations: { readOnlyHint: true } },
      ({ text }) => ({ content: [{ type: "text", text: "ok" }], structuredContent: { words: text.split(" ").length } }),
    );
    server.registerTool("plain", { description: "Plain text", inputSchema: { text: z.string() } }, () => ({ content: [{ type: "text", text: "ok" }] }));
    const runtime = new McpRuntime("stats", mcpMemory(server));
    await runtime.open();
    const specs = await runtime.tools(aiToolListEverything());
    const counted = specs.find((spec) => spec.tool.name === "count")!;
    expect(counted.outputSchema).toMatchObject({ type: "object", properties: { words: { type: "number" } } });
    expect(specs.find((spec) => spec.tool.name === "plain")!.outputSchema).toBeNull();
    expect(runtimeToolEntry(runtime, counted).outputSchema).toEqual(counted.outputSchema as Record<string, unknown>);
    expect("outputSchema" in runtimeToolEntry(runtime, specs.find((spec) => spec.tool.name === "plain")!)).toBe(false);
    await runtime.aclose();
  });
});
