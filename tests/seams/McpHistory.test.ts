import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { McpOrigin, mcpSnapshotOf, scrubMcpSnapshot } from "@agent-harness/plugin-mcp";
import type { McpServerSpec } from "@agent-harness/plugin-mcp";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";

import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { quietChat } from "../host/QuietChat";
import { httpFixture } from "../mcp/Support";

// The version history of the MCP servers a person connected (docs/MCP.md, "History"): what each service method records, that no secret value reaches the
// store, that a remove records first, and what a restore applies.

const STDIO_SCRIPT = resolve("tests/mcp/fixtures/StdioServer.ts");
const KIND = "mcp_server";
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
  delete process.env["MCP_HIST_REF"];
});

type World = { readonly host: IHost; readonly dir: string; readonly url: string };

async function open(options: { readonly versions?: false } = {}): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), "mcp-hist-"));
  dirs.push(dir);
  const web = httpFixture();
  stops.push(web.stop);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "mcp", module: "@agent-harness/plugin-mcp/Servers", options: { servers: {}, stateDir: join(dir, "mcp-state") } },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: new ScriptedGenerator(answer("done")), commit })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
    ...options,
  } as never);
  hosts.push(host);
  await quietChat(host);
  return { host, dir, url: web.url };
}

const versionsOf = async (host: IHost, key = "docs"): Promise<readonly { version: number; restoredFrom: number | null; redacted: boolean; source: string }[]> => (await host.listVersions({ kind: KIND, key })).items;
const contentOf = async (host: IHost, version: string | number, key = "docs"): Promise<Record<string, unknown> | null> => (await host.getVersion({ kind: KIND, key, version: String(version) })).content;
const serviceOf = (host: IHost) => host.kernel.root.get("mcp")!;

describe("what each hook records", () => {
  test.each<[name: string, act: (world: World) => Promise<unknown>, latest: number, check: (content: Record<string, unknown> | null) => void]>([
    ["an unchanged connect writes nothing", (w) => w.host.connectMcpServer({ serverId: "docs" }), 1, (c) => expect(c).toMatchObject({ enabled: true })],
    ["disconnect", (w) => w.host.disconnectMcpServer("docs"), 2, (c) => expect(c).toMatchObject({ enabled: false })],
    [
      "connect of a disconnected server",
      async (w) => {
        await w.host.disconnectMcpServer("docs");
        await w.host.connectMcpServer({ serverId: "docs" });
      },
      3,
      (c) => expect(c).toMatchObject({ enabled: true }),
    ],
    ["set loading", (w) => w.host.setMcpServerLoading("docs", "always"), 2, (c) => expect(c).toMatchObject({ loading: "always" })],
    ["remove is a tombstone", (w) => w.host.removeMcpServer("docs"), 2, (c) => expect(c).toBeNull()],
  ])("%s", async (_name, act, latest, check) => {
    const world = await open();
    await world.host.connectMcpServer({ serverId: "docs", url: world.url });
    expect(await versionsOf(world.host)).toHaveLength(1);
    await act(world);
    const versions = await versionsOf(world.host);
    expect(versions[0]!.version).toBe(latest);
    check(await contentOf(world.host, "latest"));
  }, 60_000);

  test("a new server and a server started by a command are v1 of their own key", async () => {
    const world = await open();
    await world.host.connectMcpServer({ serverId: "docs", url: world.url });
    await serviceOf(world.host).connectCommand({ id: "local", command: ["bun", STDIO_SCRIPT] });
    expect(await contentOf(world.host, 1)).toMatchObject({ kind: "http", target: world.url, origin: McpOrigin.User, trustAnnotations: false });
    expect(await contentOf(world.host, 1, "local")).toMatchObject({ kind: "stdio", origin: McpOrigin.User });
    expect((await versionsOf(world.host, "local")).map((one) => one.version)).toEqual([1]);
  }, 60_000);

  test("a server of the plugins file has no history", async () => {
    const world = await open();
    serviceOf(world.host).declareExternal({ id: "cfg", transport: { kind: "http", url: world.url, headers: {} }, enabled: false, trustAnnotations: false, origin: McpOrigin.Config });
    await world.host.connectMcpServer({ serverId: "cfg" });
    expect(await versionsOf(world.host, "cfg")).toEqual([]);
  }, 60_000);
});

describe("no secret value reaches the history", () => {
  const spec = (transport: McpServerSpec["transport"]): McpServerSpec => ({ id: "x", transport, enabled: true, trustAnnotations: false, origin: McpOrigin.User });

  test.each<[name: string, made: McpServerSpec, secret: string | null, redacted: boolean]>([
    ["a header that is not on the allowlist", spec({ kind: "http", url: "https://mcp.example.com/mcp", headers: { "X-Org": "LEAK-header-1" } }), "LEAK-header-1", true],
    ["an env value", spec({ kind: "stdio", command: ["bun"], env: { LOG_LEVEL: "LEAK-env-2" } }), "LEAK-env-2", true],
    ["a URL query", spec({ kind: "http", url: "https://mcp.example.com/mcp?api=LEAK-query-3", headers: {} }), "LEAK-query-3", true],
    ["URL userinfo", spec({ kind: "http", url: "https://user:LEAK-pass-4@mcp.example.com/mcp", headers: {} }), "LEAK-pass-4", true],
    ["an allowlisted header and a reference are kept", spec({ kind: "http", url: "https://mcp.example.com/mcp", headers: { Accept: "application/json", Authorization: "Bearer secret:db:x" } }), null, false],
  ])("scrub: %s", (_name, made, secret, redacted) => {
    const snapshot = mcpSnapshotOf(made);
    const scrubbed = scrubMcpSnapshot(snapshot);
    if (secret !== null) {
      expect(JSON.stringify(snapshot)).not.toContain(secret);
    } else {
      expect(scrubbed.content).toMatchObject({ headers: { Accept: "application/json", Authorization: "Bearer secret:db:x" }, secretRefs: ["Bearer secret:db:x"] });
    }
    expect(scrubbed.redacted).toBe(redacted);
  });

  test("a literal in a header, an env and a URL query never reaches document_versions or document_blobs; a reference does, and the version is flagged", async () => {
    process.env["MCP_HIST_REF"] = "the-value";
    const world = await open();
    await world.host.connectMcpServer({ serverId: "docs", url: `${world.url}?api=LEAK-query-3`, headers: { "X-Org": "LEAK-header-1", Accept: "application/json", Authorization: "Bearer secret:env:MCP_HIST_REF" } });
    await serviceOf(world.host).connectCommand({ id: "local", command: ["bun", STDIO_SCRIPT], env: { LOG_LEVEL: "LEAK-env-2", KEPT: "secret:env:MCP_HIST_REF" } });
    const db = new Database(join(world.dir, "host.db"), { readonly: true });
    try {
      const stored = JSON.stringify([db.query("select content from document_versions").all(), db.query("select * from document_blobs").all()]);
      expect(stored).not.toMatch(/LEAK-/);
      expect(stored).toContain("secret:env:MCP_HIST_REF");
      expect(stored).toContain("application/json");
    } finally {
      db.close();
    }
    expect((await versionsOf(world.host))[0]!.redacted).toBe(true);
    expect((await versionsOf(world.host, "local"))[0]!.redacted).toBe(true);
  }, 60_000);
});

describe("a remove records first", () => {
  test("a store that fails refuses the remove with version_record_failed and the server stays", async () => {
    const world = await open();
    await world.host.connectMcpServer({ serverId: "docs", url: world.url });
    const seam = world.host.kernel.root.get("versions") as unknown as { record: () => Promise<never> };
    seam.record = () => Promise.reject(new Error("store down"));
    await expect(world.host.removeMcpServer("docs")).rejects.toMatchObject({ code: "version_record_failed" });
    expect(world.host.listMcpServers().items.map((one) => one.id)).toEqual(["docs"]);
  }, 60_000);

  test("with no store the server is removed and the version is null", async () => {
    const world = await open({ versions: false });
    await world.host.connectMcpServer({ serverId: "docs", url: world.url });
    expect(await world.host.removeMcpServer("docs")).toEqual({ version: null });
    expect(world.host.listMcpServers().items).toEqual([]);
  }, 60_000);
});

describe("restore", () => {
  const restore = (world: World, key = "docs") => world.host.restoreVersion({ kind: KIND, key, version: "1" });

  test.each<[name: string, change: (w: World) => Promise<unknown>, check: (w: World) => void]>([
    ["enabled: a disconnected server is connected again", (w) => w.host.disconnectMcpServer("docs"), (w) => expect(w.host.listMcpServers().items[0]).toMatchObject({ enabled: true, status: "connected" })],
    ["loading: always goes back to on_demand", (w) => w.host.setMcpServerLoading("docs", "always"), (w) => expect(w.host.listMcpServers().items[0]).toMatchObject({ loading: "on_demand" })],
    ["a removed http server is re-declared", (w) => w.host.removeMcpServer("docs"), (w) => expect(w.host.listMcpServers().items[0]).toMatchObject({ id: "docs", origin: "user", status: "connected" })],
  ])("%s, and the restore is a new version", async (_name, change, check) => {
    const world = await open();
    await world.host.connectMcpServer({ serverId: "docs", url: world.url });
    await change(world);
    const out = await restore(world);
    expect(out).toMatchObject({ restoredFrom: 1, changed: true, version: { version: 3, restoredFrom: 1, source: "restore" } });
    check(world);
    expect((await versionsOf(world.host)).map((one) => one.version)).toEqual([3, 2, 1]);
  }, 60_000);

  test("a command server and a redacted snapshot are view and diff only: version_kind_unsupported", async () => {
    const world = await open();
    await serviceOf(world.host).connectCommand({ id: "local", command: ["bun", STDIO_SCRIPT] });
    await world.host.disconnectMcpServer("local");
    await expect(restore(world, "local")).rejects.toMatchObject({ code: "version_kind_unsupported" });
    await world.host.connectMcpServer({ serverId: "docs", url: world.url, headers: { "X-Org": "LEAK-header-1" } });
    await world.host.disconnectMcpServer("docs");
    await expect(restore(world)).rejects.toMatchObject({ code: "version_kind_unsupported" });
    expect(world.host.listMcpServers().items.map((one) => [one.id, one.enabled])).toEqual([["docs", false], ["local", false]]);
  }, 60_000);
});
