import { describe, expect, test } from "bun:test";

import type { IToolEntry } from "@agent-harness/kernel";
import { McpErrorCode, McpServerError, McpServers, McpStatus, checkPolicy, checkSpec } from "@agent-harness/plugin-mcp";
import type { McpPolicy, McpServerSpec } from "@agent-harness/plugin-mcp";
import { transports } from "./Support";

// The MCP server manager (docs/MCP.md) against a real MCP server in this process: declare, connect, tools in the registry, failure, disconnect.

const http = (id: string, extra: Partial<McpServerSpec> = {}, url = "https://mcp.example.com/mcp", headers: Record<string, string> = {}): McpServerSpec => ({
  id,
  transport: { kind: "http", url, headers },
  enabled: true,
  trustAnnotations: false,
  origin: "config",
  ...extra,
});

function open(down: readonly string[] = []): { servers: McpServers; registry: Map<string, IToolEntry>; changes: { count: number } } {
  const registry = new Map<string, IToolEntry>();
  const changes = { count: 0 };
  const servers = new McpServers({
    registerTool: (id, entry) => {
      registry.set(id, entry);
      return () => void registry.delete(id);
    },
    resolveSecret: (reference) => Promise.resolve(`value-of-${reference}`),
    transportOf: transports(down),
    onChange: () => void (changes.count += 1),
  });
  return { servers, registry, changes };
}

async function codeOf(work: () => unknown): Promise<string> {
  try {
    await work();
  } catch (error) {
    if (error instanceof McpServerError) {
      return error.code;
    }
    throw error;
  }
  return "none";
}

describe("a connected server", () => {
  test("puts its tools in the registry as server___tool, and the tools run", async () => {
    const { servers, registry } = open();
    servers.declare(http("fixture"));
    const view = await servers.connect("fixture");
    expect(view).toMatchObject({ id: "fixture", status: McpStatus.Connected, transport: "http", target: "https://mcp.example.com/mcp" });
    expect("error" in view).toBe(false);
    expect(view.tools.map((tool) => tool.name).sort()).toEqual(["fixture___add", "fixture___delete_all", "fixture___echo"]);
    expect([...registry.keys()].sort()).toEqual(["fixture___add", "fixture___delete_all", "fixture___echo"]);
    const echo = registry.get("fixture___echo")!;
    expect(await echo.handler({ text: "hi" }, { signal: new AbortController().signal } as never)).toContain("echo: hi");
    expect(registry.get("fixture___add")?.access).toBe("write");
  });

  test("a tool is read-only only when the server says so and is trusted", async () => {
    const trusted = open();
    trusted.servers.declare(http("fixture", { trustAnnotations: true }));
    await trusted.servers.connect("fixture");
    expect([...trusted.registry].map(([name, entry]) => `${name}:${entry.access}`).sort()).toEqual(["fixture___add:read", "fixture___delete_all:write", "fixture___echo:read"]);
    const untrusted = open();
    untrusted.servers.declare(http("fixture"));
    await untrusted.servers.connect("fixture");
    expect([...untrusted.registry.values()].every((entry) => entry.access === "write")).toBe(true);
  });

  test("disconnect removes the tools and leaves the server declared; connect brings them back", async () => {
    const { servers, registry } = open();
    servers.declare(http("fixture"));
    await servers.connect("fixture");
    expect(await servers.disconnect("fixture")).toMatchObject({ status: McpStatus.Idle, tools: [] });
    expect(registry.size).toBe(0);
    expect((await servers.connect("fixture")).tools).toHaveLength(3);
    expect(registry.size).toBe(3);
  });

  test("connecting again does not register a tool twice", async () => {
    const { servers, registry } = open();
    servers.declare(http("fixture"));
    await servers.connect("fixture");
    await servers.connect("fixture");
    expect(registry.size).toBe(3);
  });

  test("two servers keep their tools apart", async () => {
    const { servers, registry } = open();
    servers.declare(http("one"));
    servers.declare(http("two"));
    await Promise.all([servers.connect("one"), servers.connect("two")]);
    expect(registry.size).toBe(6);
    expect(registry.has("one___echo") && registry.has("two___echo")).toBe(true);
  });
});

describe("a server that cannot connect", () => {
  test("is failed with the reason, registers nothing, and does not stop the others", async () => {
    const { servers, registry } = open(["broken"]);
    servers.declare(http("broken"));
    servers.declare(http("fine"));
    const failures = await servers.connectAll();
    expect(failures.map((failure) => failure.code)).toEqual([McpErrorCode.ConnectFailed]);
    const views = Object.fromEntries(servers.list().map((view) => [view.id, view]));
    expect(views["broken"]).toMatchObject({ status: McpStatus.Failed, tools: [] });
    expect(views["broken"] !== undefined && "error" in views["broken"] ? views["broken"].error : "").toContain("connection refused");
    expect(views["fine"]?.status).toBe(McpStatus.Connected);
    expect([...registry.keys()].every((name) => name.startsWith("fine___"))).toBe(true);
  });

  test("can be connected again, and a disabled server is left alone by connectAll", async () => {
    const { servers } = open();
    servers.declare(http("off", { enabled: false }));
    expect(servers.list()[0]?.status).toBe(McpStatus.Disabled);
    expect(await servers.connectAll()).toEqual([]);
    expect(servers.list()[0]?.status).toBe(McpStatus.Disabled);
    expect((await servers.setEnabled("off", true)).status).toBe(McpStatus.Connected);
    expect((await servers.setEnabled("off", false)).status).toBe(McpStatus.Disabled);
  });
});

describe("what is declared", () => {
  test.each<[what: string, spec: McpServerSpec, code: string]>([
    ["an id that is not lowercase words", http("My_Server"), McpErrorCode.Invalid],
    ["an id with ___ in it", http("a___b"), McpErrorCode.Invalid],
    ["a URL that is not one", http("x", {}, "not a url"), McpErrorCode.Invalid],
    ["a URL that is not http", http("x", {}, "ftp://example.com/x"), McpErrorCode.Invalid],
    ["a URL with credentials in it", http("x", {}, "https://user:pass@example.com/mcp"), McpErrorCode.Invalid],
    ["an Authorization header that is the value", http("x", {}, undefined, { Authorization: "Bearer abc123" }), McpErrorCode.Invalid],
    ["a token header that is the value", http("x", {}, undefined, { "X-Api-Key": "abc123" }), McpErrorCode.Invalid],
    ["a command that is empty", { ...http("x"), transport: { kind: "stdio", command: [], env: {} } }, McpErrorCode.Invalid],
    ["a secret environment variable that is the value", { ...http("x"), transport: { kind: "stdio", command: ["node"], env: { GITHUB_TOKEN: "ghp_abc" } } }, McpErrorCode.Invalid],
  ])("is refused: %s", (_what, spec, code) => {
    let raised = "";
    try {
      checkSpec(spec);
    } catch (error) {
      raised = (error as McpServerError).code;
    }
    expect(raised).toBe(code);
  });

  test("a reference is accepted for a secret header, and a plain header is fine", () => {
    expect(() => checkSpec(http("x", {}, undefined, { Authorization: "Bearer secret:env:TOKEN", "X-Org": "acme" }))).not.toThrow();
  });

  test("an id declared twice is refused, an unknown id is not found", async () => {
    const { servers } = open();
    servers.declare(http("one"));
    expect(await codeOf(() => servers.declare(http("one")))).toBe(McpErrorCode.Exists);
    expect(await codeOf(() => servers.connect("nope"))).toBe(McpErrorCode.NotFound);
  });

  test("a secret reference is resolved when the server connects, never before", async () => {
    const seen: Record<string, string>[] = [];
    const registry = new Map<string, IToolEntry>();
    const servers = new McpServers({
      registerTool: (id, entry) => (registry.set(id, entry), () => void registry.delete(id)),
      resolveSecret: (reference) => Promise.resolve(`value-of-${reference}`),
      transportOf: (spec, headers) => (seen.push({ ...headers }), transports()(spec, headers, {})),
    });
    servers.declare(http("fixture", {}, undefined, { Authorization: "Bearer secret:env:GH", "X-Org": "acme" }));
    expect(seen).toEqual([]);
    await servers.connect("fixture");
    expect(seen).toEqual([{ Authorization: "Bearer value-of-secret:env:GH", "X-Org": "acme" }]);
    expect(JSON.stringify(servers.list())).not.toContain("value-of");
  });
});

describe("what a person may connect", () => {
  const person = (url: string): McpServerSpec => http("mine", { origin: "user" }, url);

  test.each<[what: string, policy: McpPolicy, url: string, allowed: boolean]>([
    ["https by default", {}, "https://mcp.example.com/mcp", true],
    ["http to this machine", {}, "http://localhost:8080/mcp", true],
    ["http to another machine is refused", {}, "http://mcp.example.com/mcp", false],
    ["...unless the deployment allows insecure", { allowInsecure: true }, "http://mcp.example.com/mcp", true],
    ["a URL on the allowed list", { allowedUrls: ["https://mcp.example.com/*"] }, "https://mcp.example.com/mcp", true],
    ["a URL off the allowed list", { allowedUrls: ["https://mcp.example.com/*"] }, "https://other.example.org/mcp", false],
    ["a blocked URL, though allowed", { allowedUrls: ["https://*"], blockedUrls: ["https://bad.example.com/*"] }, "https://bad.example.com/mcp", false],
  ])("%s", (_what, policy, url, allowed) => {
    let raised = "";
    try {
      checkPolicy(person(url), policy);
    } catch (error) {
      raised = (error as McpServerError).code;
    }
    expect(raised).toBe(allowed ? "" : McpErrorCode.Refused);
  });

  test("a person may not start a command; the operator's own servers are not held to the lists", () => {
    expect(() => checkPolicy({ ...person("https://x.example.com/m"), transport: { kind: "stdio", command: ["node"], env: {} } }, {})).toThrow(McpServerError);
    expect(() => checkPolicy(http("ops", {}, "http://anywhere.example.com/mcp"), { allowedUrls: ["https://only/*"] })).not.toThrow();
  });
});
