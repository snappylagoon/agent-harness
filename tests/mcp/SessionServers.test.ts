import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { sessionServerId } from "@agent-harness/plugin-mcp";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { quietChat } from "../host/QuietChat";
import { httpFixture } from "./Support";

// The servers a client attaches to one session (docs/MCP.md, "Session servers"), through a running host with real transports: http on this machine, and a process.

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
});

async function open(): Promise<{ host: IHost; sessionId: string; stateDir: string }> {
  const dir = mkdtempSync(join(tmpdir(), "mcp-sess-"));
  dirs.push(dir);
  const stateDir = join(dir, "mcp-state");
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "mcp", module: "@agent-harness/plugin-mcp/Servers", options: { servers: {}, stateDir } },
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

const toolNames = (host: IHost): string[] => host.kernel.root.tools.ids().filter((id) => id.includes("___")).sort();

describe("session ids", () => {
  const table: readonly (readonly [string, string, string | null])[] = [
    ["01JABCDEF1234567890XYZ", "Docs", "acp-67890xyz-docs"],
    ["sess_AB-12", "My Files!", "acp-sessab12-my-files"],
    ["01JABCDEF1234567890XYZ", "  ", null],
    ["01JABCDEF1234567890XYZ", "x".repeat(33), null],
  ];
  test.each(table)("%s + %s", (session, name, expected) => {
    if (expected === null) {
      expect(() => sessionServerId(session, name)).toThrow();
    } else {
      expect(sessionServerId(session, name)).toBe(expected);
    }
  });
});

describe("attach and detach", () => {
  test("http and stdio servers connect for the session, are not kept, and detach removes them and their tools", async () => {
    const web = httpFixture();
    stops.push(() => web.stop());
    const { host, sessionId, stateDir } = await open();
    const items = (
      await host.attachSessionMcpServers({
        caller: ann,
        sessionId,
        servers: [
          { name: "web", url: web.url, headers: { Authorization: "Bearer the-editors-own-token" } },
          { name: "local", command: "bun", args: [STDIO_SCRIPT], env: { API_KEY: "the-editors-key" } },
        ],
      })
    ).items;
    expect(items.map((one) => [one.status, one.origin])).toEqual([
      ["connected", `session:${sessionId}`],
      ["connected", `session:${sessionId}`],
    ]);
    const web1 = sessionServerId(sessionId, "web");
    expect(toolNames(host)).toContain(`${web1}___echo`);
    expect(JSON.stringify(items)).not.toContain("the-editors");
    // never kept
    expect(existsSync(join(stateDir, "mcp-servers.json")) ? readFileSync(join(stateDir, "mcp-servers.json"), "utf8") : "").not.toContain(web1);

    expect((await host.detachSessionMcpServers({ caller: ann, sessionId })).removed.toSorted()).toEqual([web1, sessionServerId(sessionId, "local")].sort());
    expect(host.listMcpServers().items).toEqual([]);
    expect(toolNames(host)).toEqual([]);
  });

  test("a server that cannot connect is returned failed and does not fail the attach", async () => {
    const web = httpFixture();
    stops.push(() => web.stop());
    const { host, sessionId } = await open();
    const items = (
      await host.attachSessionMcpServers({ caller: ann, sessionId, servers: [{ name: "up", url: web.url }, { name: "down", command: "bun", args: ["no-such-file-here.ts"] }] })
    ).items;
    expect(items.map((one) => [one.id.split("-").at(-1), one.status])).toEqual([
      ["down", "failed"],
      ["up", "connected"],
    ]);
  });

  const refused: readonly (readonly [string, readonly Record<string, unknown>[]])[] = [
    ["mcp_server_invalid", [{ name: "none" }]],
    ["mcp_server_invalid", [{ name: "both", url: "https://x.example.com/m", command: "bun" }]],
    ["mcp_server_invalid", [{ name: "  ", url: "https://x.example.com/m" }]],
    ["mcp_server_exists", [{ name: "same", url: "https://x.example.com/m" }, { name: "Same", url: "https://x.example.com/n" }]],
  ];
  test.each(refused)("%s", async (code, servers) => {
    const { host, sessionId } = await open();
    const error = await host.attachSessionMcpServers({ caller: ann, sessionId, servers: servers as never }).then(
      () => null,
      (caught: unknown) => caught as { code?: string },
    );
    expect(error?.code).toBe(code);
    expect(host.listMcpServers().items).toEqual([]);
  });

  test("a session that does not exist is refused, and deleting a session detaches its servers", async () => {
    const web = httpFixture();
    stops.push(() => web.stop());
    const { host, sessionId } = await open();
    const missing = await host.attachSessionMcpServers({ caller: ann, sessionId: "nope", servers: [] }).then(() => null, (caught: unknown) => caught as { code?: string });
    expect(missing?.code).toBe("session_not_found");
    await host.attachSessionMcpServers({ caller: ann, sessionId, servers: [{ name: "web", url: web.url }] });
    await host.deleteSession({ caller: ann, sessionId });
    expect(host.listMcpServers().items).toEqual([]);
  });
});
