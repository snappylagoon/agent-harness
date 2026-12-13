import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { quietChat } from "../host/QuietChat";
import { httpFixture } from "./Support";

// The MCP servers through a running host, with real transports: an MCP server over HTTP (this machine) and one started as a process with a command.
// What a person does in the settings screen (list, connect, disconnect, remove) is these host methods; the commands are the same from a message.

const ann = AiCallerSchema.parse({ id: "ann" });
const STDIO_SCRIPT = resolve("tests/mcp/fixtures/StdioServer.ts");
const hosts: IHost[] = [];
const dirs: string[] = [];
const stops: (() => void)[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const stop of stops.splice(0)) {
    stop();
  }
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds
    }
  }
  delete process.env["MCP_TEST_TOKEN"];
});

type Options = { servers?: Record<string, unknown>; policy?: unknown; stateDir?: string };

async function open(options: Options = {}): Promise<{ host: IHost; sessionId: string; stateDir: string }> {
  const dir = mkdtempSync(join(tmpdir(), "mcp-host-"));
  dirs.push(dir);
  const stateDir = options.stateDir ?? join(dir, "mcp-state");
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "mcp", module: "@agent-harness/plugin-mcp/Servers", options: { servers: options.servers ?? {}, stateDir, ...(options.policy === undefined ? {} : { policy: options.policy }) } },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: new ScriptedGenerator(answer("done")), commit })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
  } as never);
  hosts.push(host);
  await quietChat(host);
  const sessionId = (await host.createSession({ caller: ann })).session.id;
  return { host, sessionId, stateDir };
}

async function until(check: () => boolean, what: string, ms = 20_000): Promise<void> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`STALE: ${what}`);
}

const statusOf = (host: IHost, id: string): string | undefined => host.listMcpServers().items.find((one) => one.id === id)?.status;
const toolNames = (host: IHost): string[] => host.kernel.root.tools.list().map((row) => row.id).filter((id) => id.includes("___")).sort();

async function run(host: IHost, sessionId: string, command: string, args: string, confirmed = false): Promise<{ ok: boolean; message: string }> {
  const out = await host.runCommand({ caller: ann, sessionId, command, arguments: args, confirmed });
  if (out.kind !== "action") {
    throw new Error(`/${command} is not an action`);
  }
  return { ok: out.ok, message: out.message };
}

describe("servers declared in the plugins file", () => {
  test("an http server and a command server connect at start, their tools are in the registry and run", async () => {
    const web = httpFixture();
    stops.push(web.stop);
    process.env["MCP_TEST_TOKEN"] = "s3cr3t-token-value";
    const { host } = await open({
      servers: {
        web: { url: web.url, headers: { Authorization: "Bearer secret:env:MCP_TEST_TOKEN", "X-Org": "acme" } },
        local: { command: "bun", args: [STDIO_SCRIPT] },
      },
    });
    await until(() => statusOf(host, "web") === "connected" && statusOf(host, "local") === "connected", "both servers connect");
    expect(toolNames(host)).toEqual(["local___add", "local___delete_all", "local___echo", "web___add", "web___delete_all", "web___echo"]);

    const echo = host.kernel.root.tools.get("web___echo")!;
    expect(String(await echo.handler({ text: "over http" }, { signal: new AbortController().signal } as never))).toContain("echo: over http");
    const local = host.kernel.root.tools.get("local___add")!;
    expect(String(await local.handler({ a: 2, b: 3 }, { signal: new AbortController().signal } as never))).toContain("5");

    // the secret reached the server as the header, and is nowhere the host shows
    expect(web.seen.length).toBeGreaterThan(0);
    expect(web.seen.every((header) => header === "Bearer s3cr3t-token-value")).toBe(true);
    expect(JSON.stringify(host.listMcpServers())).not.toContain("s3cr3t-token-value");
    expect(host.listMcpServers().items.map((one) => [one.id, one.transport, one.origin])).toEqual([["local", "stdio", "config"], ["web", "http", "config"]]);
  }, 60_000);

  test("a server that cannot start is failed with a reason and the others still run", async () => {
    const web = httpFixture();
    stops.push(web.stop);
    const { host } = await open({ servers: { web: { url: web.url }, broken: { command: "no-such-program-xyz", args: [] } } });
    await until(() => statusOf(host, "web") === "connected" && statusOf(host, "broken") === "failed", "one connects, one fails");
    const broken = host.listMcpServers().items.find((one) => one.id === "broken")!;
    expect("error" in broken && broken.error.length > 0).toBe(true);
    expect(broken.tools).toEqual([]);
    expect(toolNames(host).every((name) => name.startsWith("web___"))).toBe(true);
  }, 60_000);
});

describe("a person connecting servers (the settings screen)", () => {
  test("connects a new http server by URL, lists it, disconnects it and removes it", async () => {
    const web = httpFixture();
    stops.push(web.stop);
    const { host } = await open();
    expect(host.listMcpServers().items).toEqual([]);

    const view = await host.connectMcpServer({ serverId: "docs", url: web.url });
    expect(view).toMatchObject({ id: "docs", status: "connected", origin: "user", transport: "http" });
    expect(view.tools.map((tool) => tool.name).sort()).toEqual(["docs___add", "docs___delete_all", "docs___echo"]);
    expect(toolNames(host)).toHaveLength(3);

    expect(await host.disconnectMcpServer("docs")).toMatchObject({ status: "disabled", tools: [] });
    expect(toolNames(host)).toEqual([]);
    expect(await host.connectMcpServer({ serverId: "docs" })).toMatchObject({ status: "connected" });

    expect(await host.removeMcpServer("docs")).toEqual({ version: expect.any(Number) });
    expect(host.listMcpServers().items).toEqual([]);
    expect(toolNames(host)).toEqual([]);
  }, 60_000);

  test("what a person connected comes back after a restart", async () => {
    const web = httpFixture();
    stops.push(web.stop);
    const first = await open();
    await first.host.connectMcpServer({ serverId: "docs", url: web.url });
    await first.host.dispose();
    hosts.splice(0);
    const second = await open({ stateDir: first.stateDir });
    await until(() => statusOf(second.host, "docs") === "connected", "the saved server connects again");
    expect(second.host.listMcpServers().items[0]).toMatchObject({ id: "docs", origin: "user" });
  }, 60_000);

  test("a server loads on demand until a person sets it to always, and the choice comes back after a restart", async () => {
    const web = httpFixture();
    stops.push(web.stop);
    const first = await open();
    expect(await first.host.connectMcpServer({ serverId: "docs", url: web.url })).toMatchObject({ loading: "on_demand" });
    expect(await first.host.setMcpServerLoading("docs", "always")).toMatchObject({ id: "docs", loading: "always" });
    await expect(first.host.setMcpServerLoading("nope", "always")).rejects.toMatchObject({ code: "mcp_server_not_found" });
    await first.host.dispose();
    hosts.splice(0);
    const second = await open({ stateDir: first.stateDir });
    await until(() => statusOf(second.host, "docs") === "connected", "the saved server connects again");
    expect(second.host.listMcpServers().items[0]).toMatchObject({ id: "docs", loading: "always" });
  }, 60_000);

  test("a removed server's loading choice is forgotten: added again under the same id it starts on demand", async () => {
    const web = httpFixture();
    stops.push(web.stop);
    const { host } = await open();
    await host.connectMcpServer({ serverId: "docs", url: web.url });
    await host.setMcpServerLoading("docs", "always");
    await host.removeMcpServer("docs");
    expect(await host.connectMcpServer({ serverId: "docs", url: web.url })).toMatchObject({ loading: "on_demand" });
  }, 60_000);

  test.each<[what: string, input: { serverId: string; url?: string; headers?: Record<string, string> }, code: string]>([
    ["a server with no URL that is not declared", { serverId: "nothing" }, "mcp_server_invalid"],
    ["a token written as its value", { serverId: "x", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer abc123" } }, "mcp_server_invalid"],
    ["plain http to another machine", { serverId: "x", url: "http://mcp.example.com/mcp" }, "mcp_server_refused"],
    ["a URL with credentials", { serverId: "x", url: "https://user:pass@mcp.example.com/mcp" }, "mcp_server_invalid"],
  ])("refuses %s", async (_what, input, code) => {
    const { host } = await open();
    await expect(host.connectMcpServer(input)).rejects.toMatchObject({ code });
    expect(host.listMcpServers().items).toEqual([]);
  });

  test("a server that does not answer is declared as failed and the refusal says why", async () => {
    const { host } = await open();
    await expect(host.connectMcpServer({ serverId: "down", url: "http://127.0.0.1:9/mcp" })).rejects.toMatchObject({ code: "mcp_connect_failed" });
    expect(host.listMcpServers().items[0]).toMatchObject({ id: "down", status: "failed" });
    expect("error" in host.listMcpServers().items[0]!).toBe(true);
  }, 60_000);

  test("a server of the plugins file is disconnected, not removed; an unknown one is not found", async () => {
    const web = httpFixture();
    stops.push(web.stop);
    const { host } = await open({ servers: { web: { url: web.url } } });
    await until(() => statusOf(host, "web") === "connected", "web connects");
    await expect(host.removeMcpServer("web")).rejects.toMatchObject({ code: "mcp_server_refused" });
    await expect(host.disconnectMcpServer("nope")).rejects.toMatchObject({ code: "mcp_server_not_found" });
    expect(await host.disconnectMcpServer("web")).toMatchObject({ status: "disabled" });
  }, 60_000);

  test("the deployment's policy limits the URLs a person may connect", async () => {
    const web = httpFixture();
    stops.push(web.stop);
    const { host } = await open({ policy: { allowedUrls: ["https://only.example.com/*"] } });
    await expect(host.connectMcpServer({ serverId: "docs", url: web.url })).rejects.toMatchObject({ code: "mcp_server_refused" });
  });
});

describe("the /mcp commands", () => {
  test("list, tools, connect (confirmed), disconnect and remove, from a message", async () => {
    const web = httpFixture();
    stops.push(web.stop);
    process.env["MCP_TEST_TOKEN"] = "another-secret-token";
    const { host, sessionId } = await open();
    expect((await run(host, sessionId, "mcp:list", "")).message).toBe("No MCP server is declared.");
    await expect(run(host, sessionId, "mcp:connect", `docs ${web.url}`)).rejects.toThrow(/asks for confirmation/);
    const connected = await run(host, sessionId, "mcp:connect", `docs ${web.url} MCP_TEST_TOKEN`, true);
    expect(connected).toMatchObject({ ok: true, message: "Connected docs: 3 tool(s)." });
    expect(web.seen).toContain("Bearer another-secret-token");
    expect((await run(host, sessionId, "mcp:list", "")).message).toContain("docs [connected] http");
    expect((await run(host, sessionId, "mcp:tools", "docs")).message).toContain("docs___echo");
    expect(await run(host, sessionId, "mcp:disconnect", "docs")).toMatchObject({ ok: true });
    expect(await run(host, sessionId, "mcp:remove", "docs")).toMatchObject({ ok: true });
    expect(await run(host, sessionId, "mcp:remove", "docs")).toMatchObject({ ok: false, message: expect.stringContaining("[mcp_server_not_found]") });
  }, 60_000);
});
