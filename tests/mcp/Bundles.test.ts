import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { bundleServerSpec } from "@agent-harness/plugin-mcp";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { quietChat } from "../host/QuietChat";
import { bundle as writeBundle, put } from "../marketplace/Support";
import { httpFixture } from "./Support";

// MCP servers that a plugin bundle ships (`.mcp.json`, `mcpServers` of its manifest): declared by `bundles-directory` into the `mcp-servers` plugin, off until a
// person connects them, a variable named in the bundle a reference and never a value, and a person's choice kept across a restart.

const SUPPORT = resolve("tests/mcp/Support.ts").replaceAll("\\", "/");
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
  delete process.env["BUNDLE_MCP_TOKEN"];
});

const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-bundle-"));
  dirs.push(dir);
  return dir;
};

type Mounted = { host: IHost; stateDir: string };

async function open(bundles: string, options: { stateDir?: string; withMcp?: boolean } = {}): Promise<Mounted> {
  const dir = temp();
  const stateDir = options.stateDir ?? join(dir, "state");
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      ...(options.withMcp === false ? [] : [{ id: "mcp", module: "@agent-harness/plugin-mcp/Servers", options: { stateDir } }]),
      { id: "bundles", module: "@agent-harness/plugin-marketplace/Bundles", options: { directory: bundles } },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: new ScriptedGenerator(answer("done")), commit })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
  } as never);
  hosts.push(host);
  await quietChat(host);
  return { host, stateDir };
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

const ids = (host: IHost): string[] => host.listMcpServers().items.map((one) => one.id);

/** A bundle folder `demo` with a server over http (a token named by a variable) and a server started with a command from its own folder. */
function demoBundle(parent: string, web: string): string {
  const root = writeBundle(join(parent, "demo"), { name: "demo", version: "1.0.0" });
  put(root, "server.ts", `import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";\nimport { fixtureServer } from "${SUPPORT}";\nawait fixtureServer().connect(new StdioServerTransport());\n`);
  put(root, ".mcp.json", JSON.stringify({ mcpServers: { web: { url: web, headers: { Authorization: "Bearer ${BUNDLE_MCP_TOKEN}", "X-Org": "acme" } }, local: { command: "bun", args: ["${CLAUDE_PLUGIN_ROOT}/server.ts"] } } }));
  return root;
}

describe("a bundle's MCP servers", () => {
  test("are declared off, as <bundle>-<server> from the bundle, and nothing runs until a person connects one", async () => {
    const web = httpFixture();
    stops.push(web.stop);
    const parent = temp();
    demoBundle(parent, web.url);
    const { host } = await open(parent);
    await until(() => ids(host).length === 2, "both servers are declared");
    expect(host.listMcpServers().items.map((one) => [one.id, one.origin, one.status, one.tools.length])).toEqual([["demo-local", "bundle:demo", "disabled", 0], ["demo-web", "bundle:demo", "disabled", 0]]);
    // the folder variable is the bundle's own folder in the command shown
    const target = host.listMcpServers().items.find((one) => one.id === "demo-local")?.target ?? "";
    expect(target).toContain("server.ts");
    expect(target).not.toContain("CLAUDE_PLUGIN_ROOT");
    expect(web.seen).toEqual([]);
    expect(host.kernel.root.tools.list().filter((row) => row.id.includes("___"))).toEqual([]);
  }, 60_000);

  test("connect with the bundle's variable as the token, and a command from the bundle's own folder", async () => {
    const web = httpFixture();
    stops.push(web.stop);
    process.env["BUNDLE_MCP_TOKEN"] = "bundle-secret-value";
    const parent = temp();
    demoBundle(parent, web.url);
    const { host } = await open(parent);
    await until(() => ids(host).length === 2, "declared");

    expect(await host.connectMcpServer({ serverId: "demo-web" })).toMatchObject({ status: "connected" });
    expect(web.seen.every((header) => header === "Bearer bundle-secret-value")).toBe(true);
    expect(JSON.stringify(host.listMcpServers())).not.toContain("bundle-secret-value");

    const local = await host.connectMcpServer({ serverId: "demo-local" });
    expect(local.tools.map((tool) => tool.name).sort()).toEqual(["demo-local___add", "demo-local___delete_all", "demo-local___echo"]);
    expect(String(await host.kernel.root.tools.get("demo-local___add")!.handler({ a: 4, b: 5 }, { signal: new AbortController().signal } as never))).toContain("9");
  }, 60_000);

  test("a bundle's server is disconnected, not removed", async () => {
    const parent = temp();
    demoBundle(parent, "https://mcp.example.com/mcp");
    const { host } = await open(parent);
    await until(() => ids(host).length === 2, "declared");
    await expect(host.removeMcpServer("demo-web")).rejects.toMatchObject({ code: "mcp_server_refused" });
  }, 60_000);

  test("a person's choice is kept: connected once, it connects again after a restart", async () => {
    const web = httpFixture();
    stops.push(web.stop);
    process.env["BUNDLE_MCP_TOKEN"] = "bundle-secret-value";
    const parent = temp();
    demoBundle(parent, web.url);
    const first = await open(parent);
    await until(() => ids(first.host).length === 2, "declared");
    await first.host.connectMcpServer({ serverId: "demo-web" });
    await first.host.dispose();
    hosts.splice(0);

    const second = await open(parent, { stateDir: first.stateDir });
    await until(() => second.host.listMcpServers().items.find((one) => one.id === "demo-web")?.status === "connected", "it connects again on its own");
    expect(second.host.listMcpServers().items.find((one) => one.id === "demo-local")?.status).toBe("disabled");
  }, 60_000);

  test("with no mcp-servers plugin the bundle still loads and its servers are named, not run", async () => {
    const parent = temp();
    writeBundle(join(parent, "plain"), { name: "plain", skills: { hello: "Hello." }, files: { ".mcp.json": JSON.stringify({ mcpServers: { x: { url: "https://mcp.example.com/mcp" } } }) } });
    const { host } = await open(parent, { withMcp: false });
    expect(host.kernel.root.skills.get("plain:hello")).toBeDefined();
    expect(() => host.listMcpServers()).toThrow();
  }, 60_000);
});

describe("how a bundle writes a server", () => {
  const spec = (raw: unknown) => bundleServerSpec("acme", "Issue Tracker", raw, "/plugins/acme");

  test("the id, the folder variable, and a variable named for a secret", () => {
    const made = spec({ command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/dist/server.js"], env: { GITHUB_TOKEN: "${GITHUB_TOKEN}", MODE: "fast" } });
    expect(made).toMatchObject({ id: "acme-issue-tracker", origin: "bundle:acme", enabled: false, transport: { kind: "stdio", command: ["node", "/plugins/acme/dist/server.js"], env: { GITHUB_TOKEN: "secret:env:GITHUB_TOKEN", MODE: "fast" } } });
  });

  test.each<[what: string, raw: unknown]>([
    ["neither a URL nor a command", { enabled: true }],
    ["an sse server", { type: "sse", url: "https://mcp.example.com/sse" }],
    ["a secret written as its value", { url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer abc123" } }],
    ["not an object", "x"],
  ])("refuses %s", (_what, raw) => {
    expect(() => spec(raw)).toThrow();
  });
});
