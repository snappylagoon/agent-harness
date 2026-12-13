import { WireErrorCode } from "@agent-harness/client-sdk";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import type { DemoContext } from "./Context";
import type { DemoVersions } from "./Versions";

// The MCP servers of the demo world (docs/MCP.md): what the settings screen lists and does, with no host behind it. Two servers of the plugins file (one
// connected, one that did not start) and whatever a person connects. The refusals are the host's: a secret written as its value, plain http to
// another machine, no URL for a server that is not declared, a server that does not answer.

type Tool = { name: string; description: string; access: string };

type DemoServer = {
  id: string;
  transport: "http" | "stdio";
  target: string;
  origin: string;
  status: "disabled" | "idle" | "connecting" | "connected" | "failed";
  error: string | null;
  /** How its tools reach the model: the default is on demand. */
  loading: "always" | "on_demand";
  tools: Tool[];
  /** When it last connected; shown only while it is connected. */
  connectedAt: string;
};

const toolsOf = (id: string): Tool[] => [
  { name: `${id}___search`, description: "Search the server's documents", access: "read" },
  { name: `${id}___fetch`, description: "Fetch one document by its address", access: "read" },
  { name: `${id}___update`, description: "Change a document", access: "write" },
];

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/;
const SECRET_HEADER = /authorization|token|key|secret|password|cookie|credential/i;
const REFERENCE = /^secret:[a-z][a-z0-9_-]*:.+$/;

export function createMcp(context: DemoContext, versions: DemoVersions): Script {
  const now = (): string => context.now();
  const servers: DemoServer[] = [
    { id: "docs", transport: "http", target: "https://mcp.docs.example.com/mcp", origin: "config", status: "connected", error: null, loading: "on_demand", tools: toolsOf("docs").slice(0, 2), connectedAt: now() },
    { id: "files", transport: "stdio", target: "npx -y @modelcontextprotocol/server-filesystem ~/Documents", origin: "config", status: "failed", error: "spawn npx ENOENT", loading: "on_demand", tools: [], connectedAt: now() },
  ];
  const operatorOnly = (): void => {
    if (!context.operator) {
      throw fail(WireErrorCode.ForbiddenScope, "This needs the config:admin scope");
    }
  };
  const view = (server: DemoServer): Record<string, unknown> => ({
    id: server.id,
    transport: server.transport,
    target: server.target,
    origin: server.origin,
    status: server.status,
    enabled: server.status !== "disabled",
    loading: server.loading,
    error: server.error,
    tools: server.tools,
    connectedAt: server.status === "connected" ? server.connectedAt : null,
  });
  const find = (id: string): DemoServer => {
    const found = servers.find((server) => server.id === id);
    if (found === undefined) {
      throw fail("mcp_server_not_found", `no MCP server named ${id}`);
    }
    return found;
  };
  const connected = (server: DemoServer, tools: Tool[]): void => {
    server.status = "connected";
    server.error = null;
    server.tools = tools;
    server.connectedAt = now();
  };

  return {
    "mcp.servers.list": () => {
      operatorOnly();
      return { items: servers.map(view), nextCursor: null };
    },
    "mcp.servers.connect": (params) => {
      operatorOnly();
      const { serverId, url, headers } = params as { serverId: string; url?: string; headers?: Record<string, string> };
      const declared = servers.find((server) => server.id === serverId);
      if (declared !== undefined) {
        if (declared.transport === "stdio" && declared.id === "files") {
          declared.status = "failed";
          declared.error = "spawn npx ENOENT";
          throw fail("mcp_connect_failed", `${serverId}: spawn npx ENOENT`);
        }
        connected(declared, toolsOf(serverId));
        return view(declared);
      }
      if (url === undefined) {
        throw fail("mcp_server_invalid", `${serverId} is not declared: give its URL to connect it`);
      }
      for (const [name, value] of Object.entries(headers ?? {})) {
        if (SECRET_HEADER.test(name) && !REFERENCE.test(value.replace(/^Bearer\s+/i, "").trim())) {
          throw fail("mcp_server_invalid", `the header ${name} looks like a secret: write it as a reference (secret:env:NAME), not the value`);
        }
      }
      if (/^http:/.test(url) && !LOCAL.test(url)) {
        throw fail("mcp_server_refused", `${url} is plain http to another machine: use https`);
      }
      const server: DemoServer = { id: serverId, transport: "http", target: url.replace(/[?#].*$/, ""), origin: "user", status: "connecting", error: null, loading: "on_demand", tools: [], connectedAt: now() };
      servers.push(server);
      if (url.includes("down")) {
        server.status = "failed";
        server.error = "connection refused";
        throw fail("mcp_connect_failed", `${serverId}: connection refused`);
      }
      connected(server, toolsOf(serverId));
      return view(server);
    },
    "mcp.servers.disconnect": (params) => {
      operatorOnly();
      const server = find((params as { serverId: string }).serverId);
      server.status = "disabled";
      server.error = null;
      server.tools = [];
      return view(server);
    },
    "mcp.servers.set_loading": (params) => {
      operatorOnly();
      const { serverId, loading } = params as { serverId: string; loading: "always" | "on_demand" };
      const server = find(serverId);
      server.loading = loading;
      return view(server);
    },
    "mcp.servers.remove": (params) => {
      operatorOnly();
      const server = find((params as { serverId: string }).serverId);
      if (server.origin !== "user") {
        throw fail("mcp_server_refused", `${server.id} is declared in the plugins file or a bundle, not connected by a person: disconnect it, or remove it there`);
      }
      servers.splice(servers.indexOf(server), 1);
      // a tombstone, so the removed server stays restorable in the history
      return { version: versions.record("mcp_server", server.id, null) };
    },
  };
}
