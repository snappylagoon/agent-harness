import { describe, expect, test } from "bun:test";

import { isAgentError } from "@agent-harness/client-sdk";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { LOADING, STATUS, actionOf, canRemove, connectProblems, headersOf, originLabel, otherLoading, readOnlyTools } from "@agent-harness/app/features/settings/Mcp";
import type { McpServer, McpTone } from "@agent-harness/app/features/settings/Mcp";

// The MCP servers tab (docs/MCP.md): its logic, and the demo world it runs on through the real client with every answer checked against the protocol schema.

const server = (change: Partial<McpServer> = {}): McpServer => ({ id: "docs", transport: "http", target: "https://x.example.com/mcp", origin: "config", status: "connected", enabled: true, loading: "on_demand", error: null, tools: [], connectedAt: null, ...change });

describe("how a server reads", () => {
  test.each<[status: McpServer["status"], label: string, tone: McpTone]>([
    ["connected", "Connected", "ok"],
    ["failed", "Failed", "bad"],
    ["connecting", "Connecting", "busy"],
    ["idle", "Not connected", "idle"],
    ["disabled", "Disconnected", "idle"],
  ])("%s is %s", (status, label, tone) => {
    expect(STATUS[status]).toEqual({ label, tone });
  });

  test.each<[origin: string, label: string]>([
    ["config", "Plugins file"],
    ["user", "Added here"],
    ["bundle:acme", "Plugin acme"],
  ])("%s is %s", (origin, label) => {
    expect(originLabel(origin)).toBe(label);
  });

  test.each<[status: McpServer["status"], action: "connect" | "disconnect"]>([
    ["connected", "disconnect"],
    ["connecting", "disconnect"],
    ["failed", "connect"],
    ["idle", "connect"],
    ["disabled", "connect"],
  ])("a %s server's button is %s", (status, action) => {
    expect(actionOf(server({ status }))).toBe(action);
  });

  test("only a server added here can be removed, and read-only tools are counted", () => {
    expect(canRemove(server({ origin: "user" }))).toBe(true);
    expect([canRemove(server({ origin: "config" })), canRemove(server({ origin: "bundle:acme" }))]).toEqual([false, false]);
    expect(readOnlyTools(server({ tools: [{ name: "a", description: "", access: "read" }, { name: "b", description: "", access: "write" }, { name: "c", description: "", access: "unknown" }] }))).toBe(1);
  });
});

describe("the loading toggle", () => {
  test.each<[from: McpServer["loading"], to: McpServer["loading"], label: string]>([
    ["on_demand", "always", "Load on demand"],
    ["always", "on_demand", "Always send"],
  ])("%s is shown as %s and changes to %s", (from, to, label) => {
    expect(otherLoading(from)).toBe(to);
    expect(LOADING[from].label).toBe(label);
  });
});

describe("the connect form", () => {
  test.each<[what: string, form: { id: string; url: string; tokenEnv: string }, problems: number]>([
    ["a good one", { id: "docs", url: "https://mcp.example.com/mcp", tokenEnv: "" }, 0],
    ["a good one with a token variable", { id: "issue-tracker", url: "https://mcp.example.com/mcp", tokenEnv: "GITHUB_TOKEN" }, 0],
    ["http to this machine", { id: "local", url: "http://localhost:8080/mcp", tokenEnv: "" }, 0],
    ["a name with capitals", { id: "Docs", url: "https://mcp.example.com/mcp", tokenEnv: "" }, 1],
    ["a name with ___ or underscores", { id: "my_docs", url: "https://mcp.example.com/mcp", tokenEnv: "" }, 1],
    ["no address", { id: "docs", url: "", tokenEnv: "" }, 1],
    ["an address that is not http", { id: "docs", url: "ftp://example.com/x", tokenEnv: "" }, 1],
    ["an address with a password in it", { id: "docs", url: "https://me:secret@example.com/mcp", tokenEnv: "" }, 1],
    ["a token typed as the value", { id: "docs", url: "https://mcp.example.com/mcp", tokenEnv: "ghp_abc 123" }, 1],
    ["everything wrong", { id: "", url: "nope", tokenEnv: "a b" }, 3],
  ])("%s: %d problem(s)", (_what, form, problems) => {
    expect(connectProblems(form)).toHaveLength(problems);
  });

  test("a token is sent as the name of a variable, never as a value", () => {
    expect(headersOf("")).toBeUndefined();
    expect(headersOf("  ")).toBeUndefined();
    expect(headersOf("GITHUB_TOKEN")).toEqual({ Authorization: "Bearer secret:env:GITHUB_TOKEN" });
  });
});

describe("the demo world, through the client with every answer validated", () => {
  const client = (options: { operator?: boolean } = {}) => createDemoBackend({ validate: true, ...options }).client;
  const code = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise;
      return "no error";
    } catch (error) {
      return isAgentError(error) ? error.code : String(error);
    }
  };

  test("lists one server connected and one failed, with their tools and the reason", async () => {
    const { items } = await client().mcp.servers.list({});
    expect(items.map((one) => [one.id, one.status, one.origin])).toEqual([["docs", "connected", "config"], ["files", "failed", "config"]]);
    expect(items[0]?.tools.map((tool) => tool.name)).toEqual(["docs___search", "docs___fetch"]);
    expect(items[1]?.error).toContain("ENOENT");
  });

  test("connects a new server, disconnects it, connects it again and removes it", async () => {
    const mcp = (await Promise.resolve(client())).mcp.servers;
    const added = await mcp.connect({ serverId: "issues", url: "https://mcp.example.com/mcp?key=1", headers: { Authorization: "Bearer secret:env:TOKEN" }, trustAnnotations: false });
    expect(added).toMatchObject({ id: "issues", status: "connected", origin: "user", target: "https://mcp.example.com/mcp" });
    expect(await mcp.disconnect({ serverId: "issues" })).toMatchObject({ status: "disabled", tools: [] });
    expect(await mcp.connect({ serverId: "issues", trustAnnotations: false })).toMatchObject({ status: "connected" });
    expect(await mcp.remove({ serverId: "issues" })).toHaveProperty("version");
    expect((await mcp.list({})).items.map((one) => one.id)).toEqual(["docs", "files"]);
  });

  test("a server loads on demand until it is set to always, and the choice shows in the list", async () => {
    const mcp = client().mcp.servers;
    expect((await mcp.list({})).items.map((one) => one.loading)).toEqual(["on_demand", "on_demand"]);
    expect(await mcp.setLoading({ serverId: "docs", loading: "always" })).toMatchObject({ id: "docs", loading: "always" });
    expect((await mcp.list({})).items.map((one) => one.loading)).toEqual(["always", "on_demand"]);
    expect(await code(mcp.setLoading({ serverId: "nope", loading: "always" }))).toBe("mcp_server_not_found");
  });

  test.each<[what: string, input: { serverId: string; url?: string; headers?: Record<string, string> }, expected: string]>([
    ["no URL for a server that is not declared", { serverId: "nothing" }, "mcp_server_invalid"],
    ["a token written as its value", { serverId: "x", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer abc123" } }, "mcp_server_invalid"],
    ["plain http to another machine", { serverId: "x", url: "http://mcp.example.com/mcp" }, "mcp_server_refused"],
    ["a server that does not answer", { serverId: "x", url: "https://down.example.com/mcp" }, "mcp_connect_failed"],
  ])("refuses %s", async (_what, input, expected) => {
    expect(await code(client().mcp.servers.connect({ ...input, trustAnnotations: false }))).toBe(expected);
  });

  test("a server of the plugins file is not removed, an unknown one is not found, and a plain token may not touch any of it", async () => {
    const mcp = client().mcp.servers;
    expect(await code(mcp.remove({ serverId: "docs" }))).toBe("mcp_server_refused");
    expect(await code(mcp.disconnect({ serverId: "nope" }))).toBe("mcp_server_not_found");
    expect(await code(client({ operator: false }).mcp.servers.list({}))).toBe("forbidden_scope");
  });
});
